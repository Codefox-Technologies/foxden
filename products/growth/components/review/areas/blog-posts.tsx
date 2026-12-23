import { Icon } from "@/packages/brand/react/icons";
import { PreviewFrame } from "@/packages/brand/react/PreviewFrame";
import { publishAskedPostAction, releaseBlogChangeAction, sendBackBlogChangeAction, sendBackPostAction } from "@/app/(app)/blog/actions";
import { heldBlogView } from "@/components/blog/held-rows";
import { blogSite, postContextFor } from "@/lib/blog/context";
import { openBlogChange } from "@/lib/blog/held-changes";
import { listPostVersions, postView } from "@/lib/blog/posts";
import { postBlocker } from "@/lib/blog/publish";
import { BLOG_LIMITS } from "@/lib/blog/words";
import { renderPost } from "@/lib/blog/render";
import type { Db } from "@/lib/db/client";
import type { WaitingItem } from "@/lib/outward/types";
import { When } from "../When";
import { ReviewBody, ReviewParts } from "../ReviewBody";
import type { Call } from "../types";
import type { ReviewView } from "../load";
import type { AreaReviews } from "./index";
import { RELEASE_SAYS } from "@/lib/outward/release-words";
import { ReadOnlyNote } from "@/packages/brand/react/Notice";
import { HOLD_WHO } from "@/lib/outward/words";

const bare = (act: () => Promise<unknown>): Call => ({ shape: "bare", act: act as Extract<Call, { shape: "bare" }>["act"] });
const form = (act: (prev: never, form: FormData) => Promise<unknown>): Call => ({ shape: "form", act: act as unknown as Extract<Call, { shape: "form" }>["act"], fields: {} });

/**
 * `id` is `settings` for a held change to the blog, else the post's. The answers are Blog settings' and
 * the record's own actions, bound to what this read drew: for a post, the version it froze.
 */

async function postAskReview(db: Db, item: WaitingItem): Promise<ReviewView | null> {
  const view = await postView(db, item.id);
  if (!view?.ask) return null;
  const asked = (await listPostVersions(db, item.id)).find((v) => v.id === view.ask!.versionId);
  if (!asked) return null;
  const s = await blogSite(db);
  const dates = view.post.firstPublishedAt ? { first: view.post.firstPublishedAt, updated: view.post.publishedAt } : undefined;
  const html = renderPost(asked.document, await postContextFor(db, s, { slug: asked.slug, headline: asked.document.head.headline }, asked.document, dates), { preview: true, noScript: true, endFormId: s.blog.endFormId, endGuideId: s.blog.endGuideId }).html;
  const later = asked.asked?.for && asked.asked.for.getTime() > Date.now() ? asked.asked.for : null;
  // The address the release puts live, and the parts of it a preview does not draw.
  const address = `${s.view.address}${asked.slug}`.replace(/^https?:\/\//, "");
  const doc = asked.document;
  const names = new Map(s.categories.map((c) => [c.id, c.name]));
  const parts = [
    { label: "Address", now: address },
    { label: "Categories", now: doc.head.categoryIds.map((id) => names.get(id) ?? "One that no longer exists").join(", ") || "None" },
    { label: "Search title", now: doc.settings.title || doc.head.headline || "Untitled post" },
    { label: "Description", now: doc.settings.description || doc.head.standfirst || "(none)" },
    { label: "Link card picture", now: doc.settings.image ? "A picture of its own" : doc.head.cover.src ? "The cover" : "None" },
    { label: "Search engines may list it", now: doc.settings.index ? "Yes" : "No" },
  ];
  return {
    body: (
      <ReviewBody
        item={item}
        asks={<>asks to publish version {asked.number}{later ? " at its time" : ""}</>}
        when={later ? <When at={later} /> : "As soon as you publish it"}
        facts={
          <li>
            <Icon name="globe" size={14} />
            {address}
          </li>
        }
        thing={<PreviewFrame html={html} title={`${item.title}, version ${asked.number}, as a reader would see it`} scale={0.5} height={520} eager />}
        extra={<ReviewParts groups={[{ title: "Beside the post", rows: parts }]} />}
      />
    ),
    decision: item.decide
      ? {
          confirm: RELEASE_SAYS.blogPost(address, Boolean(later)),
          blocked: await postBlocker(db, asked.document),
          release: bare(publishAskedPostAction.bind(null, asked.id)),
          done: { words: later ? `Version ${asked.number} is scheduled, as asked.` : `Version ${asked.number} is live, as asked.`, at: later ? later.toISOString() : null },
          sendBack: form(sendBackPostAction.bind(null, asked.id)),
          sendBackDone: "Sent back. Nothing goes live.",
          reason: true,
          reasonMax: BLOG_LIMITS.reason,
        }
      : null,
    readOnly: item.decide ? null : <ReadOnlyNote title={HOLD_WHO.anyone}>Nothing goes live until then.</ReadOnlyNote>,
  };
}

export const postReviews: AreaReviews = {
  async blog_post(db, _user, item) {
    if (item.id !== "settings") return postAskReview(db, item);
    const held = await openBlogChange(db);
    if (!held) return null;
    const view = await heldBlogView(db, held);
    // A change to the blog's address is a manager's; any other change, anyone's who can use the app.
    const addressChange = "fields" in held.change && !!held.change.fields && "domainId" in held.change.fields;
    return {
      body: (
        <ReviewBody
          item={item}
          asks={<>asks to change {view.about}</>}
          thing={
            <ReviewParts
              groups={[
                { title: "What changes", rows: view.rows.filter((r) => r.changed).map((r) => ({ label: r.label, was: r.now, now: r.asked })) },
                { title: "Stays as it is", rows: view.rows.filter((r) => !r.changed).map((r) => ({ label: r.label, now: r.asked })) },
              ]}
            />
          }
        />
      ),
      decision: item.decide
        ? {
            confirm: RELEASE_SAYS.blogChange,
            blocked: null,
            release: bare(releaseBlogChangeAction.bind(null, held.id, view.fingerprint)),
            done: { words: "Released. Readers see it now." },
            sendBack: form(sendBackBlogChangeAction.bind(null, held.id)),
            sendBackDone: "Sent back. The blog stays as it is.",
            reason: true,
            reasonMax: BLOG_LIMITS.reason,
          }
        : null,
      readOnly: item.decide ? null : <ReadOnlyNote title={addressChange ? HOLD_WHO.managers : HOLD_WHO.anyone}>The blog stays as it is until then.</ReadOnlyNote>,
    };
  },
};
