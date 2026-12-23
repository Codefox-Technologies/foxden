/** A leaf file: it imports nothing, so the kinds' union never makes an import cycle. */
// `post.publish_video` is run by the worker's video lane, never the main worker.
export const SOCIAL_JOB_KINDS = ["post.publish", "social.tick", "social.read_figures", "social.check_accounts", "post.comment", "social.blog_draft", "social.feed_draft", "social.read_feed", "social.by_hand_mail", "post.publish_video", "social.read_audience"] as const;
export type SocialChainKind = "social.tick" | "social.check_accounts" | "social.read_audience";
