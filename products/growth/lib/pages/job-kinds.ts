/** A leaf file: it imports nothing, so the kinds' union never makes an import cycle. */
export const PAGES_JOB_KINDS = [
  "page_domains.check_daily",
  "page_tests.promote_clear",
  "forms.signup_posts",
] as const;
export type PagesChainKind = "page_domains.check_daily" | "page_tests.promote_clear";
