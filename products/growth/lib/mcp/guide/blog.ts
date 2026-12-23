import { POSTS_GUIDE } from "@/lib/blog/guide-text";
import { GUIDES_GUIDE } from "@/lib/guides/guide-text";
import { SITES_GUIDE } from "@/lib/sites/guide-text";

/**
 * The line is at most 100 characters; the guide, joined from its parts, at most 1,500, and names only tools that
 * exist.
 */
const PARTS = [POSTS_GUIDE, GUIDES_GUIDE, SITES_GUIDE].filter(Boolean);

export const BLOG_GUIDE = PARTS.length ? `Blog: ${PARTS.join(" ")}` : "";
export const BLOG_LINE = BLOG_GUIDE ? "the company's blog, guides given for an address, its website's sign-ups" : "";
export const BLOG_TITLE = "";
