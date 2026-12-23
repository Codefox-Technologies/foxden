import { slugify } from "@codefox/shared/format/slug.ts";

export const FORM_KEY = /^[a-z][a-z0-9_]*$/;

/** Derives a key from a form name — the dashboard's slug rule. */
export function slugifyFormKey(name: string): string {
  const slug = slugify(name, { separator: "_" });
  if (!slug) return "";
  return /^[a-z]/.test(slug) ? slug : `form_${slug}`;
}
