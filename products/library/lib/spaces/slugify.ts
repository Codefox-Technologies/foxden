import { slugify as sharedSlugify } from "@codefox/shared/format/slug.ts";

/** No database behind it, so New space can show the address as the person types. */
export function slugify(name: string): string {
  return sharedSlugify(name, { decompose: "before-lowercase", maxLength: 48, retrimAfterCut: true, fallback: "space" });
}

/**
 * `base` itself, or `base` and one tail (four characters, or six on an older space). Read only from the
 * space's own address and what was typed.
 */
export function saysWords(slug: string, base: string): boolean {
  return slug === base || (slug.startsWith(`${base}-`) && /^[a-z0-9]{4}([a-z0-9]{2})?$/.test(slug.slice(base.length + 1)));
}
