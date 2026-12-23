/** The named ones first, newest first, then the rest, starting on the latest named one. */
export interface Pickable {
  number: number;
  name: string | null;
}

export interface Picked<T extends Pickable> {
  versions: T[];
  /** The version the picker starts on: the latest named one, else the latest. */
  preselect: number | null;
  latest: number | null;
}

export function namedFirst<T extends Pickable>(vs: readonly T[]): Picked<T> {
  const newest = [...vs].sort((a, b) => b.number - a.number);
  const named = newest.filter((v) => v.name);
  return { versions: [...named, ...newest.filter((v) => !v.name)], preselect: named[0]?.number ?? newest[0]?.number ?? null, latest: newest[0]?.number ?? null };
}
