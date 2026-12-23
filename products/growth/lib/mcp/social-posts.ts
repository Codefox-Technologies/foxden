import { iso, strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import type { PostState } from "@/lib/db/schema/social";
import { NETWORKS } from "@/lib/social/networks";
import { SERVICES, type ServiceId } from "@/lib/social/services";
import { checkPost, createPost, deletePost, duplicatePost, getPost, goesByHand, listPosts, updatePost, type PostView } from "@/lib/social/posts";
import { SERIES_DAYS } from "@/lib/social/series";
import { applyImageOps, IMAGE_OP_NAMES, MAX_IMAGE_OPS } from "@/lib/social/media-ops";
import { POST_REFUSE, POST_STATE_COPY, TARGET_STATE_COPY } from "@/lib/social/words";
import { standoutOut } from "./social-standout";
import { ADD, answer, CHANGE, confirmProp, DESTROY, READ, refuse, type Tool } from "./kit";
import { documentOut } from "./social-documents";

/** An account with no service named is Zernio's. */
const serviceOfView = (p: { accounts: Array<{ id: string; service: ServiceId | null }> }, accountId: string): ServiceId => p.accounts.find((a) => a.id === accountId)?.service ?? "zernio";

const POST_ID = { type: "string", description: "The post's id (pst_...), from list_posts or create_post" } as const;
const STATES = Object.keys(POST_STATE_COPY) as PostState[];

const FIELDS = {
  text: { type: "string", description: "The text every network gets, unless it has a version of its own" },
  account_ids: { type: "array", items: { type: "string" }, description: "The accounts it goes to (list_social_accounts): the company's for a company post, your own for yours" },
  name: { type: "string", description: "Optional: a name for lists and the calendar; the first words of the text otherwise" },
  link: { type: "string", description: "Optional: an https address; its page's card is read once. Empty to remove it" },
  images: {
    type: "array",
    items: { type: "object", properties: { image_id: { type: "string", description: "From upload_image or the image library" }, alt: { type: "string", description: "The picture described for people who cannot see it (required before it goes)" } } },
    description: "Optional: pictures in order, each with its alt text",
  },
  versions: { type: "object", description: "Optional: { network: text } for a network's own version (bluesky, mastodon, linkedin, facebook, instagram, threads, x, tiktok, youtube, pinterest, google_business, reddit, telegram, discord, slack); a network left out uses the shared text" },
  title: { type: "string", description: "Optional: a title for the networks that take one (a YouTube video's, a Reddit post's, a pin's, a TikTok photo post's); YouTube and Reddit need one. Empty to remove it" },
  by_hand: { type: "array", items: { type: "string" }, description: "Optional: account ids this post goes to by hand: nothing is sent there; at its time its person is told, posts it themself and marks it posted. An account its posting service cannot post to today (Reddit now) goes by hand whatever this says. An empty list sends to every other account" },
  publish_at: { type: "string", description: "Optional: a draft's planned time on the calendar (an ISO 8601 instant with its offset); nothing goes until it is published or scheduled. Empty to clear" },
  series: { type: "string", description: "Optional: the series it belongs to, by name (\"Bay of the week\"); a name not used before makes the series. Empty to take it out of its series" },
  series_day: { type: "string", enum: ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "none"], description: "Optional: the day of the week the series goes out on, so the calendar shows the weeks it has no post; none to clear it. Needs a series" },
  thread: {
    type: "array",
    maxItems: 24,
    items: {
      type: "object",
      properties: {
        text: { type: "string", description: "This part's words" },
        images: { type: "array", items: { type: "object", properties: { image_id: { type: "string" }, alt: { type: "string" } } }, description: "Optional: this part's pictures in order, each with its alt text" },
      },
    },
    description:
      "Optional: make the post a thread. The parts after the first, in order (text and images above are part 1), each replying to the one before; at most 25 parts in all. X, Bluesky, Mastodon and Threads get it as a thread (X and Threads only through Zernio); every other network gets all parts as one post, a blank line apart, unless it has its own version. A thread takes no first comment. An empty list makes it one post again",
  },
  first_comment: { type: "string", description: "Optional: a first comment, posted by the same account under the post right after it (text only); empty to remove it" },
  first_comment_versions: { type: "object", description: "Optional: { network: text } for a network's own first comment; an empty text means none on that network" },
  leave_out_signature: { type: "array", items: { type: "string" }, description: "Optional: account ids this post leaves its signature off (get_social_account shows an account's); an empty list adds it everywhere again" },
  video_id: { type: "string", description: "Optional: the post's one video (vid_..., from upload_video or list_videos); a post carries pictures or one video, never both. Empty to take it off" },
  document_id: { type: "string", description: "Optional: the post's one PDF (sdc_..., from upload_document), which LinkedIn shows as a swipeable document; never beside pictures or a video. Its title is network_options.linkedin.document_title. Empty to take it off" },
  network_options: {
    type: "object",
    description:
      "Optional: how a network takes the post, where it offers a choice: { linkedin: { document_title }, instagram: { as: reel | story, in_feed: true | false }, facebook: { as: post | reel | story }, youtube: { privacy: public | unlisted | private }, tiktok: { privacy: everyone | friends | followers | only_me }, x: { replies: everyone | following | mentioned | subscribers | verified (who can reply) } }. A network named is replaced whole; null clears it. Unset: a reel shown in the feed on Instagram, a reel on Facebook where the video fits one, public on YouTube, everyone may reply on X. Who can reply is part of what a person releases, and a post whose posting service cannot set it is stopped. LinkedIn needs document_title (at most 400 characters) for a post carrying a PDF. TikTok has no default (its own rule): a post to TikTok, pictures or video, is stopped until tiktok.privacy is named",
  },
} as const;

function inputOf(args: Record<string, unknown>) {
  const versions = args.versions && typeof args.versions === "object" ? Object.fromEntries(Object.entries(args.versions as Record<string, unknown>).map(([k, v]) => [k, typeof v === "string" ? { text: v } : v])) : args.versions;
  return {
    ...(args.text !== undefined ? { text: args.text } : {}),
    ...(args.name !== undefined ? { name: args.name } : {}),
    ...(args.link !== undefined ? { link: args.link } : {}),
    ...(args.images !== undefined ? { media: args.images } : {}),
    ...(args.thread !== undefined ? { thread: args.thread } : {}),
    ...(args.versions !== undefined ? { versions } : {}),
    ...(args.account_ids !== undefined ? { accountIds: args.account_ids } : {}),
    ...(args.publish_at !== undefined ? { publishAt: args.publish_at } : {}),
    ...(args.series !== undefined ? { series: args.series } : {}),
    ...(args.series_day !== undefined ? { seriesDay: args.series_day } : {}),
    ...(args.leave_out_signature !== undefined ? { signatureOff: args.leave_out_signature } : {}),
    ...(args.first_comment !== undefined ? { firstComment: args.first_comment } : {}),
    ...(args.first_comment_versions !== undefined ? { firstCommentVersions: args.first_comment_versions } : {}),
    ...(args.title !== undefined ? { title: args.title } : {}),
    ...(args.by_hand !== undefined ? { byHand: args.by_hand } : {}),
    ...(args.video_id !== undefined ? { video: args.video_id === "" ? null : args.video_id } : {}),
    ...(args.document_id !== undefined ? { document: args.document_id === "" ? null : args.document_id } : {}),
    ...(args.network_options !== undefined ? { networkOptions: args.network_options } : {}),
  };
}

/** `full` adds what each network gets and what stops it. */
export function postOut(p: PostView, full = false) {
  const checked = full ? checkPost(p) : null;
  return {
    post_id: p.id,
    name: p.name,
    series: p.series ? { name: p.series.name, day: p.series.weekday ? SERIES_DAYS[p.series.weekday - 1] : null } : null,
    whose: p.whose,
    owner: p.ownerName,
    text: p.text,
    ...(p.title ? { title: p.title } : {}),
    versions: Object.fromEntries(Object.entries(p.versions).map(([k, v]) => [k, v?.text ?? ""])),
    link: p.link ? { url: p.link.url, title: p.link.title, description: p.link.description, card_read: p.link.fetch === "ok", card_picture: !!p.link.card_image } : null,
    images: p.media.map((m) => ({ image_id: m.imageId, alt: m.alt, width: m.width, height: m.height })),
    ...(p.thread.length ? { thread: p.thread.map((x, i) => ({ part: i + 2, text: x.text, images: x.media.map((m) => ({ image_id: m.imageId, alt: m.alt })) })) } : {}),
    ...(p.video ? { video: { video_id: p.video.id, name: p.video.name, facts: p.video.facts, alt: p.video.alt, cover: p.video.cover } } : {}),
    ...(p.document ? { document: documentOut(p.document) } : {}),
    ...(Object.keys(p.networkOptions).length ? { network_options: p.networkOptions } : {}),
    accounts: p.accounts.map((a) => ({ account_id: a.id, network: a.network, handle: a.handle, can_post: a.canPost, ...(goesByHand(p, a) ? { by_hand: true } : a.service ? { through: SERVICES[a.service].name } : {}), ...(a.canPost ? {} : { problem: a.sentence ?? a.words }) })),
    publish_at: iso(p.publishAt),
    state: p.state,
    words: p.words,
    version: p.version,
    prepared_by_agent: p.preparedByAgent,
    in_queue: p.inQueue,
    repeat: p.repeat ? { index: p.repeat.index, times: p.repeat.times, stopped: p.repeat.stopped } : null,
    first_comment: p.firstComment ? { text: p.firstComment.text, versions: Object.fromEntries(Object.entries(p.firstComment.versions ?? {}).map(([k, v]) => [k, v?.text ?? ""])) } : null,
    signatures: p.accounts.filter((a) => p.signatures[a.id]).map((a) => ({ account_id: a.id, words: p.signatures[a.id], left_out: p.signatureOff.includes(a.id) })),
    ...(p.askedAt ? { asked: { by: p.askedByName, at: iso(p.askedAt), for: iso(p.askedFor), note: p.askNote, version: p.askedVersion } } : {}),
    ...(p.sentBackAt ? { sent_back: { by: p.sentBackByName, at: iso(p.sentBackAt), reason: p.sentBackReason } } : {}),
    ...(p.earlier.length ? { earlier: p.earlier.map((e) => ({ network: e.network, account_id: e.accountId, came_to: e.state, why: e.failureDetail, closed_at: iso(e.closedAt) })) } : {}),
    ...(p.releasedAt ? { released: { by: p.releasedByName, at: iso(p.releasedAt), approved_by: p.approvedByName } } : {}),
    targets: p.targets.map((t) => {
      const network = NETWORKS[t.network];
      return {
        account_id: t.accountId,
        network: t.network,
        state: t.state,
        words: TARGET_STATE_COPY[t.state].label,
        published_at: iso(t.publishedAt),
        url: t.remoteUrl,
        // How far a thread got.
        ...(t.parts ? { parts_up: t.parts.up, parts: t.parts.of, part_urls: t.parts.urls } : {}),
        ...(t.failure ? { why: t.failureDetail ?? t.failure } : {}),
        ...(t.state === "queued" && t.nextAttemptAt ? { goes_at: iso(t.nextAttemptAt) } : {}),
        figures: t.figures
          ? { counts: Object.fromEntries(network.limits.figures.filter((f) => t.figures![f] !== undefined).map((f) => [network.figureWords[f]?.label ?? f, t.figures![f]])), read_at: iso(t.figuresReadAt), as_reported_by: t.route === "service" ? SERVICES[serviceOfView(p, t.accountId)].name : network.label, says: network.noFigures }
          : null,
        ...(t.figuresError ? { figures_error: { at: iso(t.figuresErrorAt), why: t.figuresError } } : {}),
        ...(() => {
          // The words to post by hand where its first comment did not go or is not known.
          const c = p.comments.find((x) => x.accountId === t.accountId);
          if (!c) return {};
          const words = ((p.frozen ?? {}) as Record<string, { comment?: { text: string } | null }>)[t.accountId]?.comment?.text ?? null;
          return { first_comment: { state: c.state, url: c.remoteUrl, ...(c.failureDetail ? { why: c.failureDetail } : {}), ...(["failed", "unknown", "not_sent"].includes(c.state) ? { words_if_failed: words } : {}) } };
        })(),
      };
    }),
    ...(checked
      ? {
          renditions: checked.targets.map(({ account, rendered }) => ({
            account_id: account.id,
            network: account.network,
            text: rendered.rendition.text,
            length: rendered.length.used,
            max: rendered.length.max,
            pictures: rendered.rendition.images.map((i) => ({ image_id: i.imageId, alt: i.alt })),
            ...(rendered.rendition.video ? { video: { video_id: rendered.rendition.video.videoId, as: rendered.rendition.video.way, ...(rendered.rendition.video.inFeed !== undefined ? { in_feed: rendered.rendition.video.inFeed } : {}), ...(rendered.rendition.video.privacy ? { privacy: rendered.rendition.video.privacy } : {}) } } : {}),
            ...(rendered.rendition.document ? { document: { document_id: rendered.rendition.document.documentId, title: rendered.rendition.document.title, pages: rendered.rendition.document.pages } } : {}),
            ...(rendered.rendition.privacy ? { privacy: rendered.rendition.privacy } : {}),
            card: rendered.rendition.card ? { url: rendered.rendition.card.url, title: rendered.rendition.card.title } : null,
            // Part 1 is text and length above.
            ...(rendered.rendition.parts ? { parts: rendered.rendition.parts.map((x, i) => ({ part: i + 2, text: x.text, length: rendered.lengths[i + 1], pictures: x.images.map((m) => ({ image_id: m.imageId, alt: m.alt })) })) } : {}),
            stops: rendered.findings.filter((f) => f.severity === "stop").map((f) => f.words),
            advice: rendered.findings.filter((f) => f.severity === "advice").map((f) => f.words),
          })),
          stops: checked.stop,
        }
      : {}),
  };
}

const readPost = async (user: User, id: unknown) => getPost(getDb(), user, strArg(id));

const createPostTool: Tool = {
  def: {
    name: "create_post",
    title: "Write a social post as a draft",
    description:
      "Write a social post once as a draft, for Bluesky, Mastodon, LinkedIn, Facebook or Instagram: its text, the accounts it goes to (list_social_accounts), and optionally a link (its " +
      "card is read once), the later parts of a thread (thread), pictures with alt text, one video (video_id, from upload_video, and how each network takes it, network_options) or one PDF for LinkedIn (document_id, from upload_document, titled in network_options.linkedin.document_title), a version of its own per network, a name, a planned time and a series. As the " +
      "company (whose company, the default) or as you (whose me; an agent writes only as the company). Nothing goes " +
      "out: check_post says what each network gets, then publish_post or schedule_post. Returns { post_id, version, state }.",
    inputSchema: { type: "object", properties: { ...FIELDS, whose: { type: "string", enum: ["company", "me"], description: "company (the default) or me" } }, required: ["text", "account_ids"] },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await createPost(getDb(), ctx.user, { ...inputOf(args), whose: args.whose });
    if (isRefused(done)) return refuse(done.error);
    return answer({ post_id: done.id, version: done.version, state: done.state });
  },
};

const IMAGE_OPS = {
  type: "array",
  minItems: 1,
  maxItems: MAX_IMAGE_OPS,
  description:
    "Optional: change the pictures by image_id without sending the list again, all or nothing (a bad one refuses the call and changes nothing), each op naming a picture the post holds: " +
    "move { op: 'move', image_id, position } (a place from 1), set_alt { op: 'set_alt', image_id, alt }, remove { op: 'remove', image_id }, " +
    "replace { op: 'replace', image_id, with_image_id, alt? } (the new picture takes its place; its alt text is empty until given, and a post does not go without one). Not with images",
  items: {
    oneOf: [
      { type: "object", additionalProperties: false, required: ["op", "image_id", "position"], properties: { op: { const: "move" }, image_id: { type: "string" }, position: { type: "integer", minimum: 1 } } },
      { type: "object", additionalProperties: false, required: ["op", "image_id", "alt"], properties: { op: { const: "set_alt" }, image_id: { type: "string" }, alt: { type: "string" } } },
      { type: "object", additionalProperties: false, required: ["op", "image_id"], properties: { op: { const: "remove" }, image_id: { type: "string" } } },
      { type: "object", additionalProperties: false, required: ["op", "image_id", "with_image_id"], properties: { op: { const: "replace" }, image_id: { type: "string" }, with_image_id: { type: "string" }, alt: { type: "string" } } },
    ],
  },
} as const;

const updatePostTool: Tool = {
  def: {
    name: "update_post",
    title: "Change a draft post's words or accounts",
    description:
      "Change a draft's text, thread, accounts, link, pictures, video or PDF (document_id), versions, name, planned time or series: only what is given. A change to a " +
      "post that waits for a person or is scheduled takes it back to draft, and the answer says so in `said`. A post " +
      "with anything published is not changed. versions replaces the network versions as they are unless versions_merge is true, " +
      `which merges the given ones into them (null takes one away); image_ops (${IMAGE_OP_NAMES.join(", ")}) change the pictures by image_id. ` +
      "With version (from get_post), refused, with nothing changed, if the post's words, pictures, accounts or link changed since you read it. Returns the post with its new version.",
    inputSchema: {
      type: "object",
      properties: {
        post_id: POST_ID,
        ...FIELDS,
        version: { type: "integer", minimum: 1, description: "Optional: the version get_post answered. Refused, with nothing changed, if what goes out (text, versions, pictures, accounts, link, video) changed since. Left out, no check." },
        versions_merge: { type: "boolean", description: "Optional: true merges the given versions into the post's own, by network (null removes a network's version) instead of replacing them all. Needs versions" },
        image_ops: IMAGE_OPS,
      },
      required: ["post_id"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const id = strArg(args.post_id);
    const input: Record<string, unknown> = inputOf(args);
    if (args.version !== undefined && (typeof args.version !== "number" || !Number.isInteger(args.version) || args.version < 1)) return refuse("version is the whole number get_post answered.");
    if (args.versions_merge !== undefined && typeof args.versions_merge !== "boolean") return refuse("versions_merge is true or false.");
    let version: number | undefined = args.version as number | undefined;
    if (args.versions_merge === true || args.image_ops !== undefined) {
      const p = await readPost(ctx.user, id);
      if (!p) return refuse(POST_REFUSE.notFound);
      if (args.versions_merge === true) {
        const given = input.versions;
        if (!given || typeof given !== "object" || Array.isArray(given)) return refuse("versions_merge needs versions: { network: text }.");
        const merged: Record<string, unknown> = Object.fromEntries(Object.entries(p.versions).filter(([, v]) => v).map(([k, v]) => [k, { text: v!.text }]));
        for (const [k, v] of Object.entries(given)) {
          if (v === null) delete merged[k];
          else merged[k] = v;
        }
        input.versions = merged;
      }
      if (args.image_ops !== undefined) {
        if (args.images !== undefined) return refuse("Give images (the whole list) or image_ops (changes to it), not both.");
        const done = applyImageOps(p.media.map((m) => ({ image_id: m.imageId, alt: m.alt })), args.image_ops);
        if (!done.ok) return refuse(done.message);
        input.media = done.media;
      }
      // What was merged onto is what is saved: the check runs under the post's lock in updatePost.
      if (version !== undefined && version !== p.version) return refuse("Someone changed this post a moment ago. Look at it again.");
      version ??= p.version;
    }
    const done = await updatePost(getDb(), ctx.user, id, input, version !== undefined ? { version } : {});
    if (isRefused(done)) return refuse(done.error);
    return answer({ post: postOut((await readPost(ctx.user, args.post_id))!), ...(done.said ? { said: done.said } : {}) });
  },
};

const getPostTool: Tool = {
  def: {
    name: "get_post",
    title: "Get one social post: where it went and what it did",
    description:
      "Get one post and how it did: on each account, published or not and why, its link, and its likes and other figures " +
      "in that network's own words. Also its words, state, version, who asked or released it, any reason it was sent back, " +
      "and its renditions with what stops them, and its notes for the team (the last 50, oldest first; can_mention for " +
      "add_post_note), and does_well where it did much better than usual. Changes nothing.",
    inputSchema: { type: "object", properties: { post_id: POST_ID }, required: ["post_id"] },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const p = await readPost(ctx.user, args.post_id);
    if (!p) return refuse(POST_REFUSE.notFound);
    const { listNotes, mentionable } = await import("@/lib/social/notes");
    const { noteOut } = await import("./social-notes");
    const { postShortLink } = await import("@/lib/social/shorten");
    const short = await postShortLink(getDb(), p);
    const { repeatOf } = await import("@/lib/social/repeats");
    const set = p.repeat ? await repeatOf(getDb(), { repeatId: p.repeat.id, repeatIndex: p.repeat.index }) : null;
    return answer({ post: { ...postOut(p, true), ...(set ? { repeat: { index: set.index, times: set.times, stopped: !!set.stoppedAt, ids: set.posts.map((x) => x.id) } } : {}), notes: (await listNotes(getDb(), ctx.user, p.id, 50)).map(noteOut), can_mention: (await mentionable(getDb())).map((m) => ({ user_id: m.id, name: m.name || m.email })), short_link: short ? { short_link_id: short.id, code: short.code, to: short.to, clicks: short.clicks } : null, ...(await standoutOut(p.id)) } });
  },
};

const listPostsTool: Tool = {
  def: {
    name: "list_posts",
    title: "List social posts",
    description:
      "List social posts and how each did on LinkedIn, Bluesky, Mastodon, Facebook or Instagram, most recently changed " +
      "first, 50 a page (pass after with the last answer's next): each with its id, name, accounts, state, time, and each " +
      "network's figures in its own words. Narrow by state, account, whose (company, mine, everyone) and a planned-time " +
      "period. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        state: { type: "array", items: { type: "string", enum: [...STATES] }, description: "Only these states" },
        account_id: { type: "string", description: "Only posts to this account" },
        whose: { type: "string", enum: ["company", "mine", "everyone"], description: "company, mine, or everyone (the default)" },
        from: { type: "string", description: "Only posts planned or scheduled from this instant" },
        to: { type: "string", description: "Only posts planned or scheduled before this instant" },
        in_queue: { type: "boolean", description: "Optional: true for only posts in the queue (their time given by add_post_to_queue)" },
        after: { type: "string", description: "The next page's cursor, from the last answer" },
        limit: { type: "integer", description: "At most this many, up to 100" },
      },
    },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const states = (Array.isArray(args.state) ? args.state : typeof args.state === "string" ? [args.state] : []).map(String);
    const bad = states.find((s) => !(STATES as string[]).includes(s));
    if (bad) return refuse(`${bad} is not a state: ${STATES.join(", ")}.`);
    const when = (v: unknown) => (typeof v === "string" && v ? new Date(v) : undefined);
    const from = when(args.from);
    const to = when(args.to);
    if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) return refuse("Give from and to as instants with their offset.");
    const page = await listPosts(getDb(), ctx.user, {
      states: states as PostState[],
      accountId: strArg(args.account_id) || undefined,
      whose: args.whose === "company" || args.whose === "mine" ? args.whose : "everyone",
      from,
      to,
      inQueue: args.in_queue === true,
      after: strArg(args.after) || null,
      limit: typeof args.limit === "number" ? args.limit : undefined,
    });
    return answer({ posts: page.rows.map((p) => postOut(p)), next: page.next });
  },
};

const checkPostTool: Tool = {
  def: {
    name: "check_post",
    title: "Check what each network gets of a post",
    description:
      "Check a post as \"Before it goes\" does: for each account, the text as that network gets it, its length counted the " +
      "way that network counts and its limit, its pictures and card, a thread's later parts each with its own length (parts), what stops it and what is worth knowing; and the " +
      "first thing that stops the post, or null. Changes nothing.",
    inputSchema: { type: "object", properties: { post_id: POST_ID }, required: ["post_id"] },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const p = await readPost(ctx.user, args.post_id);
    if (!p) return refuse(POST_REFUSE.notFound);
    const out = postOut(p, true);
    return answer({ post_id: p.id, version: p.version, renditions: out.renditions, stops: out.stops });
  },
};

const duplicatePostTool: Tool = {
  def: {
    name: "duplicate_post",
    title: "Duplicate a social post as a draft",
    description:
      "Copy any post as a new draft: its words, versions, link and pictures, and its accounts where the copy is of the " +
      "same voice. whose makes the copy the company's or yours (the company's page's own version of a person's post). " +
      "Returns { post_id }.",
    inputSchema: { type: "object", properties: { post_id: POST_ID, whose: { type: "string", enum: ["company", "me"], description: "Optional: whose the copy is" } }, required: ["post_id"] },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await duplicatePost(getDb(), ctx.user, strArg(args.post_id), { whose: args.whose });
    if (isRefused(done)) return refuse(done.error);
    return answer({ post_id: done.id, version: done.version, state: done.state });
  },
};

const deletePostTool: Tool = {
  def: {
    name: "delete_post",
    title: "Delete a draft social post",
    description: "Delete a draft for good: its writer, or a person who can manage the company's posts (a person's own: its writer or its owner). A post that went out stays. Pass confirm equal to post_id.",
    inputSchema: { type: "object", properties: { post_id: POST_ID, ...confirmProp("post_id") }, required: ["post_id", "confirm"] },
    annotations: DESTROY,
    confirm: { arg: "post_id" },
  },
  handler: async (ctx, args) => {
    const done = await deletePost(getDb(), ctx.user, strArg(args.post_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ deleted: done.id });
  },
};

export const draftTools: readonly Tool[] = [createPostTool, updatePostTool, getPostTool, listPostsTool, checkPostTool, duplicatePostTool, deletePostTool];
