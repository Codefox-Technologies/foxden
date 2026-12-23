/** Imports nothing, so the kinds' union never makes an import cycle. */
export const BLOG_JOB_KINDS = ["blog.publish_due", "blog.tick", "guides.deliver", "images.small_copies", "search.read_daily", "guides.file"] as const;
export type BlogChainKind = "blog.tick" | "search.read_daily";
