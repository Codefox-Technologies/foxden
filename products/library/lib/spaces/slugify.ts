import { slugify as sharedSlugify } from "@codefox/shared/format/slug.ts";

/**
 * A space's address from its name: lowercase words joined by hyphens, as 0001's CHECK wants. On its own, with no
 * database behind it, so New space can show the address a name will get as the person types it.
 */
export function slugify(name: string): string {
  return sharedSlugify(name, { decompose: "before-lowercase", maxLength: 48, retrimAfterCut: true, fallback: "space" });
}

/**
 * Whether an address already says these words: it is `base` itself, or `base` and one tail (today's four characters,
 * or the six a space made earlier carries). A manager who asks for the words their space's address has
 * keeps it as it is. Read from the space's own address and what was typed, and from nothing else.
 */
export function saysWords(slug: string, base: string): boolean {
  return slug === base || (slug.startsWith(`${base}-`) && /^[a-z0-9]{4}([a-z0-9]{2})?$/.test(slug.slice(base.length + 1)));
}
