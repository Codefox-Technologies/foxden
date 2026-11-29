/**
 * The rail's sections (0043; the owner's ruling): one per space type, in the organisation's order and under
 * the plural it gave the type, each holding that type's spaces. A person's own space heads the first section that
 * shows every space (the team spaces', as Codefox has them), or its own section when every type is capped. A personal
 * space that is someone else's (an agent's, which its owner manages beside it; `anothers`) is in no section: it is
 * not the viewer's and it is no team's, and they reach it from All spaces. A type
 * with a cap is a group of things (den canon v9, 4.2): its rows take no g letters, whatever the type says, since they
 * change as people work. Pure, so Node's tests read it.
 */

export interface SectionType {
  key: string;
  plural: string;
  railCap: number | null;
  goLetters: boolean;
}

export interface RailSection<T extends SectionType, S> {
  /** The fold state's key: the type's key, or `personal`. */
  id: string;
  label: string;
  /** null: the section a person's own space stands in alone, every type being capped. */
  type: T | null;
  spaces: S[];
  /** A group of things: pinned, then recent, then All <plural>. */
  capped: boolean;
  /** Its spaces take g letters. */
  letters: boolean;
}

export function railSections<T extends SectionType, S extends { typeKey: string | null; anothers?: boolean }>(types: readonly T[], all: readonly S[]): Array<RailSection<T, S>> {
  const spaces = all.filter((s) => !s.anothers);
  const known = new Set(types.map((t) => t.key));
  const own = spaces.filter((s) => !s.typeKey || !known.has(s.typeKey));
  const sections = types.map((type): RailSection<T, S> => ({
    id: type.key,
    label: type.plural,
    type,
    spaces: spaces.filter((s) => s.typeKey === type.key),
    capped: type.railCap !== null,
    letters: type.railCap === null && type.goLetters,
  }));
  const home = sections.find((x) => !x.capped);
  if (home) home.spaces.unshift(...own);
  else if (own.length) sections.unshift({ id: "personal", label: "Your space", type: null, spaces: [...own], capped: false, letters: true });
  return sections.filter((x, i) => x.spaces.length > 0 || i === 0);
}

/**
 * A type's plural inside a sentence ("All clients · 24", canon 4.2): its first letter lowered, unless the first word
 * is an initialism the organisation wrote in capitals ("NHS trusts" stays as written).
 */
export function inSentence(plural: string): string {
  const first = plural.split(/\s+/)[0] ?? "";
  if (first.length > 1 && first === first.toUpperCase()) return plural;
  return plural.charAt(0).toLowerCase() + plural.slice(1);
}

/**
 * A type's singular inside a sentence, after the article its first letter takes ("One is a client", "One is an
 * engagement"), lowered as `inSentence` lowers it.
 */
export function withArticle(singular: string): string {
  const word = inSentence(singular.trim());
  return `${/^[aeiou]/i.test(word) ? "an" : "a"} ${word}`;
}
