import { iso, strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { blogSite, postContextFor } from "@/lib/blog/context";
import { checkPost } from "@/lib/blog/document";
import { checkPostNow } from "@/lib/blog/facts";
import { listPostVersions, postView, type PostVersionView } from "@/lib/blog/posts";
import { moveScheduledPost, publishBlogPost, restorePostVersion, unpublishPost, unschedulePost } from "@/lib/blog/publish";
import { renderPost } from "@/lib/blog/render";
import { POST_REFUSE, PUBLISH_REFUSE } from "@/lib/blog/words";
import { getDb } from "@/lib/db/client";
import { DOCUMENT, NOTE, POST_ID, postOut } from "./blog-post-out";
import { answer, CHANGE, confirmProp, OUTWARD, READ, refuse, SEND, type Tool } from "./kit";

/**
 * While the hold is on every publish and move through a tool asks instead, whoever's connection it comes over.
 * Stopping (unschedule, unpublish, archive) is never held.
 */

const AT = { type: "string", description: 'When it goes live, an ISO 8601 instant with its offset ("2027-03-11T09:00:00+00:00"), at least two minutes and at most a year ahead' } as const;
const ZONE = { type: "string", description: "Optional: the zone the time was chosen on (an IANA name, such as Europe/London), for the words a person reads" } as const;
const FINGERPRINT = { type: "string", description: "Optional: the fingerprint get_blog_post answered. Refused, with nothing published or asked, if the post changed since." } as const;

const versionOut = (v: PostVersionView) => ({
  version: v.number,
  made_at: v.madeAt.toISOString(),
  made_by: v.madeBy ? { name: v.madeBy.name, agent: v.madeBy.agent } : null,
  went_live_at: v.publishedAt ? iso(v.publishedAt) : null,
  live: v.live,
  scheduled_for: v.scheduledFor ? iso(v.scheduledFor) : null,
  ask: v.asked ? { asked_at: iso(v.asked.at), asked_for: v.asked.for ? iso(v.asked.for) : null, asked_by: v.asked.by ? { name: v.asked.by.name, agent: v.asked.by.agent } : null, note: v.asked.note } : null,
  answer: v.answer ? { answer: v.answer.kind, by: v.answer.by, at: v.answer.at ? iso(v.answer.at) : null, note: v.answer.note } : null,
});

const renderPostTool: Tool = {
  def: {
    name: "render_blog_post",
    title: "Render a blog post",
    description:
      "A blog post as its readers get it, as HTML drawn in the blog's design: its draft (post_id), one of its versions " +
      "(post_id and version), or a post document you wrote (document). With the problems that would stop it going live " +
      "(`fix`) and what is worth checking (`advice`). A form's per-visit fields are left blank. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        post_id: POST_ID,
        version: { type: "integer", minimum: 1, description: "One of the post's versions (list_blog_post_versions)" },
        document: DOCUMENT,
      },
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const id = strArg(args.post_id);
    if (id && args.document !== undefined) return refuse("Give a post_id or a document, not both.");
    const s = await blogSite(db);
    let doc;
    let slug = "preview";
    let dates;
    if (id) {
      const view = await postView(db, id);
      if (!view) return refuse(POST_REFUSE.notFound(id));
      doc = view.post.draft;
      slug = view.post.slug;
      if (args.version !== undefined) {
        const version = (await listPostVersions(db, id)).find((v) => v.number === args.version);
        if (!version) return refuse(PUBLISH_REFUSE.noVersion(String(args.version)));
        doc = version.document;
        slug = version.slug;
      }
      if (view.post.firstPublishedAt) dates = { first: view.post.firstPublishedAt, updated: view.post.publishedAt };
    } else {
      if (args.document === undefined) return refuse("Give a post_id, or a document to render.");
      const read = checkPost(args.document);
      if (!read.document) return refuse(read.problems[0]?.sentence ?? "This is not a post this server can read.");
      doc = read.document;
    }
    const { problems } = await checkPostNow(db, doc);
    const ctx = await postContextFor(db, s, { slug, headline: doc.head.headline }, doc, dates);
    return answer({ html: renderPost(doc, ctx, { endFormId: s.blog.endFormId, endGuideId: s.blog.endGuideId }).html, problems: problems.map((p) => ({ level: p.level, sentence: p.sentence })) });
  },
};

const publishPostTool: Tool = {
  def: {
    name: "publish_blog_post",
    title: "Publish or schedule a blog post",
    description:
      "Ask for a post's draft to go live at its address, now or at a time (at). While the workspace's hold is on (the " +
      "default, get_agent_hold) every call asks, whoever's connection it comes over: the draft is kept as a numbered " +
      "version that waits for a person, with the time it asks for, and the person publishes exactly that version (at " +
      "that time, when it is still ahead) or sends it back with a reason on the post's record (get_blog_post then says " +
      "so). With the hold off it goes live at once, or is scheduled: the version goes at its time after its checks pass " +
      "again then. Refused with the first thing that stops it going live (get_blog_post's problems), when an ask already " +
      "waits, and, with fingerprint, when the post changed since you read it. A post's address is fixed once it is live " +
      "or scheduled. Pass confirm equal to post_id. Returns { post_id, outcome: published, scheduled or asked, version, at, address }.",
    inputSchema: {
      type: "object",
      properties: {
        post_id: POST_ID,
        at: AT,
        zone: ZONE,
        note: NOTE,
        fingerprint: FINGERPRINT,
        ...confirmProp("post_id"),
      },
      required: ["post_id", "confirm"],
    },
    annotations: SEND,
    confirm: { arg: "post_id" },
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const done = await publishBlogPost(db, ctx.user, strArg(args.post_id), { via: "tool", at: args.at, zone: args.zone, note: args.note, fingerprint: args.fingerprint });
    if (isRefused(done)) return refuse(done.error);
    const view = (await postView(db, done.post.id))!;
    const n = done.version.number;
    const words =
      done.outcome === "asked"
        ? `Version ${n} waits for a person, who publishes it${done.at ? " at the time it asks for" : ""} or sends it back on the post's record. Nothing is live until then.`
        : done.outcome === "scheduled"
          ? `Version ${n} goes live at ${iso(done.at!)}, after its checks pass again then.`
          : `Version ${n} is live at ${view.address}.`;
    return answer({ post_id: done.post.id, outcome: done.outcome, version: n, at: done.at ? iso(done.at) : null, address: view.address, words });
  },
};

const movePostTool: Tool = {
  def: {
    name: "move_blog_post",
    title: "Reschedule a blog post",
    description:
      "Reschedule a blog post, as its record's Move does: the same version goes at the new time instead. The " +
      "calendar's drag moves it the same way. While the hold is on a tool's move asks instead (a version of what is " +
      "scheduled, at the new time, waits for a person; the schedule stays as it was until then). Refused when the " +
      "post is not scheduled, when an ask already waits, and for a time less than two minutes or more than a year " +
      "ahead. Returns { post_id, outcome: moved or asked, version, at }.",
    inputSchema: {
      type: "object",
      properties: {
        post_id: POST_ID,
        at: AT,
        zone: ZONE,
        note: NOTE,
      },
      required: ["post_id", "at"],
    },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const done = await moveScheduledPost(db, ctx.user, strArg(args.post_id), { at: args.at, zone: args.zone, note: args.note }, "tool");
    if (isRefused(done)) return refuse(done.error);
    const words = done.outcome === "asked" ? `Version ${done.version.number} waits for a person to publish it at ${iso(done.at)}. The post stays scheduled as it was until then.` : `Version ${done.version.number} now goes live at ${iso(done.at)}.`;
    return answer({ post_id: done.post.id, outcome: done.outcome, version: done.version.number, at: iso(done.at), words });
  },
};

const unschedulePostTool: Tool = {
  def: {
    name: "unschedule_blog_post",
    title: "Take a blog post off the schedule",
    description:
      "Take a scheduled post off the schedule, as its record's \"Take off the schedule\" does: nothing goes at that time; " +
      "the version is kept. Never held: stopping is always open. A post that is not scheduled is left as it is. Returns " +
      "the post as list_blog_posts gives it.",
    inputSchema: { type: "object", properties: { post_id: POST_ID }, required: ["post_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const done = await unschedulePost(db, ctx.user, strArg(args.post_id));
    if (isRefused(done)) return refuse(done.error);
    return answer(postOut((await postView(db, done.post.id))!));
  },
};

const unpublishPostTool: Tool = {
  def: {
    name: "unpublish_blog_post",
    title: "Take a blog post off the blog",
    description:
      "Take a post off the blog, as its record's Unpublish does: its address answers that there is no post there until " +
      "it is published again, when it keeps its first date. Never held: taking something down is always open. Its draft " +
      "and versions stay. Returns the post as list_blog_posts gives it.",
    inputSchema: { type: "object", properties: { post_id: POST_ID }, required: ["post_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const done = await unpublishPost(db, ctx.user, strArg(args.post_id));
    if (isRefused(done)) return refuse(done.error);
    return answer(postOut((await postView(db, done.post.id))!));
  },
};

const listVersionsTool: Tool = {
  def: {
    name: "list_blog_post_versions",
    title: "List a blog post's versions",
    description:
      "A post's versions, newest first, as its record lists them: each one's number, who made it and when, when it went " +
      "live, whether it is live or scheduled now, and for a version a tool asked to publish, the ask (with the time it " +
      "asked for) and the person's answer (published, scheduled, sent_back with their reason, or closed). " +
      "render_blog_post with version shows one. Changes nothing.",
    inputSchema: { type: "object", properties: { post_id: POST_ID }, required: ["post_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const id = strArg(args.post_id);
    if (!(await postView(db, id))) return refuse(POST_REFUSE.notFound(id));
    return answer({ post_id: id, versions: (await listPostVersions(db, id)).map(versionOut) });
  },
};

const restoreVersionTool: Tool = {
  def: {
    name: "restore_blog_post_version",
    title: "Bring a blog post version back into the draft",
    description:
      "Copy one of a post's versions into its draft, as the record's \"Bring into the draft\" does. Nothing goes live: " +
      "publish_blog_post does that. Returns the post as list_blog_posts gives it.",
    inputSchema: { type: "object", properties: { post_id: POST_ID, version: { type: "integer", minimum: 1, description: "The version's number (list_blog_post_versions)" } }, required: ["post_id", "version"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const done = await restorePostVersion(db, ctx.user, strArg(args.post_id), args.version);
    if (isRefused(done)) return refuse(done.error);
    return answer(postOut((await postView(db, done.id))!));
  },
};

export const blogPublishTools: readonly Tool[] = [renderPostTool, publishPostTool, movePostTool, unschedulePostTool, unpublishPostTool, listVersionsTool, restoreVersionTool];
