/**
 * Named versions in a version picker (design §6.4: "rooms and share links pin named versions"; 0034 made
 * a name mean one version of its page). The share dialog and a room item's picker list the named ones
 * first, newest first, then the rest, newest first, and start on the latest named one: a name is what
 * someone gave a version they meant to send.
 */
export interface Pickable {
  number: number;
  name: string | null;
}

export interface Picked<T extends Pickable> {
  versions: T[];
  /** The version the picker starts on: the latest named one, else the latest. */
  preselect: number | null;
  /** The page's newest version among them. */
  latest: number | null;
}

export function namedFirst<T extends Pickable>(vs: readonly T[]): Picked<T> {
  const newest = [...vs].sort((a, b) => b.number - a.number);
  const named = newest.filter((v) => v.name);
  return { versions: [...named, ...newest.filter((v) => !v.name)], preselect: named[0]?.number ?? newest[0]?.number ?? null, latest: newest[0]?.number ?? null };
}
