import { placeName } from "@codefox/shared/apps/places.ts";
import type { SpaceLink, SpaceType } from "@/lib/spaces/types";

/** Every label a type's spaces wear comes from the names its organisation gave it, never from code. */

const APP_NAMES: Readonly<Record<string, string>> = { fennec: "Fennec" };

/** The record a type's spaces stand for, as Settings names it ("Fennec company"), or null when it links to none. */
export const linkWords = (link: SpaceLink | null): string | null => (link ? `${APP_NAMES[link.app] ?? link.app} ${link.recordType}` : null);

export const placeOfLink = (link: SpaceLink): string => placeName(link.app, link.app);

/** The same record everywhere else ("company in Customers"), or null when the type links to none. */
export const recordWords = (link: SpaceLink | null): string | null => (link ? `${link.recordType} in ${placeOfLink(link)}` : null);

/**
 * "1 of 2 linked to a company in Customers", for the rows under it. With none linked and the product not
 * connected, it says why. Null for a type that links to nothing, or holds none.
 */
export function linkedWords(link: SpaceLink | null, counts: { total: number; linked: number }, connected: boolean): string | null {
  const record = recordWords(link);
  if (!record || counts.total === 0) return null;
  const a = `${/^[aeiou]/i.test(record) ? "an" : "a"} ${record}`;
  if (counts.linked >= counts.total) return counts.total === 1 ? `linked to ${a}` : `each linked to ${a}`;
  if (counts.linked > 0) return `${counts.linked.toLocaleString("en-GB")} of ${counts.total.toLocaleString("en-GB")} linked to ${a}`;
  return connected ? `none linked to ${a} yet` : `none linked to ${a}: ${placeOfLink(link!)} is not connected here`;
}

export const shellTypeOf = (t: SpaceType) => ({
  key: t.key,
  singular: t.singular,
  plural: t.plural,
  defaultVisibility: t.defaultVisibility,
  linkWords: recordWords(t.link),
  railCap: t.railCap,
  goLetters: t.goLetters,
});

export const spaceKindWords = (space: { kind: string; type: Pick<SpaceType, "singular"> | null }): string =>
  space.kind === "personal" || !space.type ? "Personal space" : space.type.singular;

export const spaceGroupWords = (space: { kind: string; type: Pick<SpaceType, "plural"> | null }): string =>
  space.kind === "personal" || !space.type ? "Personal" : space.type.plural;

export const WHAT_A_SPACE_IS = "A space is a shared home for one team, project or topic. Everyone it is shared with sees the same pages.";
