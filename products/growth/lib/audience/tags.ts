import type { Refused } from "@/lib/access/manage";
import { LIMITS } from "./words";

/** No comma: a list's cell holds several, comma-separated. */
export function cleanTag(raw: string): string {
  return raw.replace(/[\r\n,]+/g, " ").replace(/\s+/g, " ").trim();
}

export function checkTags(tags: readonly string[]): string[] | Refused {
  // In one order everywhere, so the same set reads the same.
  const clean = [...new Set(tags.map(cleanTag).filter(Boolean))].sort();
  if (clean.length > LIMITS.tags) return { error: `A contact holds at most ${LIMITS.tags} tags.` };
  if (clean.some((t) => t.length > LIMITS.tag)) return { error: `Keep each tag under ${LIMITS.tag} characters.` };
  return clean;
}
