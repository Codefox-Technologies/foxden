import { frontmatterRows } from "@/lib/editor/extensions";
import { subtitleOf } from "./subtitle";

/**
 * A doc's properties as its reading column lists them (app/(app)/p/[id]): its frontmatter's rows, each under a name a
 * person reads ("deal_stage" is "Deal stage"), never the raw key, and without what the head already says, the title it
 * shows and the subtitle under it. `source` is the frontmatter block, fences included.
 */
export function shownProperties(source: string, head: { title: string }): Array<{ key: string; label: string; value: string }> {
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const subtitle = subtitleOf(source);
  return frontmatterRows(source)
    .filter(({ key, value }) => !(key === "title" && same(value, head.title)) && !(key === "subtitle" && subtitle !== null))
    .map(({ key, value }) => ({ key, label: propertyLabel(key), value }));
}

/** A frontmatter key as words: split at underscores, hyphens, dots and a lower-to-upper change, sentence case; a word in capitals keeps them. */
export function propertyLabel(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_.-]+/)
    .filter(Boolean);
  return words.map((w, i) => (w.length > 1 && w === w.toUpperCase() ? w : i === 0 ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase())).join(" ") || key;
}
