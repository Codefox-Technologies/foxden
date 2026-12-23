/**
 * One section per space type, in the organisation's order and words. A person's own space heads the first
 * section that shows every space, or its own section when every type is capped. Someone else's personal
 * space (`anothers`, an agent's) is in no section; it is reached from All spaces. A capped type's rows
 * take no g letters, since they change as people work.
 */

export interface SectionType {
  key: string;
  plural: string;
  railCap: number | null;
  goLetters: boolean;
}

export interface RailSection<T extends SectionType, S> {
  id: string;
  label: string;
  /** null: the section a person's own space stands in alone, every type being capped. */
  type: T | null;
  spaces: S[];
  capped: boolean;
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

/** The first letter is lowered, unless the first word is an initialism ("NHS trusts" stays as written). */
export function inSentence(plural: string): string {
  const first = plural.split(/\s+/)[0] ?? "";
  if (first.length > 1 && first === first.toUpperCase()) return plural;
  return plural.charAt(0).toLowerCase() + plural.slice(1);
}
