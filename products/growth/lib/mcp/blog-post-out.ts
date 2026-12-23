import type { PostView } from "@/lib/blog/posts";

/** Its own module, so the publishing tools never import the module that lists them. */

export const POST_ID = { type: "string", description: "A post_id from list_blog_posts" } as const;
export const CATEGORY_ID = { type: "string", description: "A category_id from list_blog_categories" } as const;
export const NOTE = { type: "string", maxLength: 500, description: "Why, for the person who decides while the hold is on" } as const;
export const DOCUMENT = { type: "object", description: "A post document: { version: 1, head: {...}, blocks: [...], settings: {...} }, as the post's file (/swift/blog) holds one, each block with its id and its words as the tree list_email_blocks describes" } as const;

export const postOut = (v: PostView) => ({
  post_id: v.post.id,
  headline: v.post.headline,
  address: v.address,
  slug: v.post.slug,
  state: v.state,
  categories: v.post.draft.head.categoryIds,
  live_version: v.live?.number ?? null,
  changed_since_live: v.changedSinceLive,
  scheduled: v.scheduled ? { version: v.scheduled.number, at: v.scheduled.at.toISOString() } : null,
  waiting: v.ask ? { version: v.ask.number, asked_at: v.ask.askedAt.toISOString(), asked_for: v.ask.askedFor?.toISOString() ?? null, asked_by: v.ask.askedByName ? { name: v.ask.askedByName, agent: v.ask.askedByAgent } : null, note: v.ask.note } : null,
  first_published_at: v.post.firstPublishedAt?.toISOString() ?? null,
  archived: v.post.archivedAt !== null,
  updated_at: v.post.updatedAt.toISOString(),
});
