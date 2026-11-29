import type { SpaceLink, SpaceType } from "@/lib/spaces/types";

/**
 * A space type's words on a screen (0043): every label a type's spaces wear comes from the names its organisation
 * gave it, never from code. Headless, so a server page and a client form read it alike.
 */

const APP_NAMES: Readonly<Record<string, string>> = { fennec: "Fennec" };

/** The record a type's spaces stand for, in words ("Fennec company"), or null when it links to none. */
export const linkWords = (link: SpaceLink | null): string | null => (link ? `${APP_NAMES[link.app] ?? link.app} ${link.recordType}` : null);

/**
 * How many of a linked type's spaces are linked to their record, for its collection's scope line: true for the rows
 * under it whether or not the product is connected ("each linked to a Fennec company", "1 of 2 linked to a Fennec
 * company", "none linked to a Fennec company yet"). With none linked and the product not connected, it says why, so a
 * column of "Not linked" is explained rather than contradicted. Null for a type that links to nothing, or holds none.
 */
export function linkedWords(link: SpaceLink | null, counts: { total: number; linked: number }, connected: boolean): string | null {
  const record = linkWords(link);
  if (!record || counts.total === 0) return null;
  const a = `${/^[aeiou]/i.test(record) ? "an" : "a"} ${record}`;
  if (counts.linked >= counts.total) return counts.total === 1 ? `linked to ${a}` : `each linked to ${a}`;
  if (counts.linked > 0) return `${counts.linked.toLocaleString("en-GB")} of ${counts.total.toLocaleString("en-GB")} linked to ${a}`;
  return connected ? `none linked to ${a} yet` : `none linked to ${a}: ${APP_NAMES[link!.app] ?? link!.app} is not connected here`;
}

/** What New space and the rail need of a type. */
export const shellTypeOf = (t: SpaceType) => ({
  key: t.key,
  singular: t.singular,
  plural: t.plural,
  defaultVisibility: t.defaultVisibility,
  linkWords: linkWords(t.link),
  railCap: t.railCap,
  goLetters: t.goLetters,
});

/** How a space's kind reads where its type is named: its type's name for one, else what a personal space is. */
export const spaceKindWords = (space: { kind: string; type: Pick<SpaceType, "singular"> | null }): string =>
  space.kind === "personal" || !space.type ? "Personal space" : space.type.singular;

/** The group a space is listed under (move, new room): its type's plural, or Personal. */
export const spaceGroupWords = (space: { kind: string; type: Pick<SpaceType, "plural"> | null }): string =>
  space.kind === "personal" || !space.type ? "Personal" : space.type.plural;

/** What a space is, in one plain sentence, wherever a person first meets one (Home, New space). */
export const WHAT_A_SPACE_IS = "A space is a shared home for one team, project or topic. Everyone it is shared with sees the same pages.";
