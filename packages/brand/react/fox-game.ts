import type { SafeStorage } from "./storage";
import type { FoxZone } from "./fox-interact";
import { secretLabel } from "./fox-run.ts";
import { FOX_MESSAGES, type FoxMessages } from "./messages/fox.ts";

/**
 * Eight tricks to find by playing with the fox. Nothing tells you they exist, and each announces itself once, so a
 * product page is never interrupted by it. Remembered per browser, per product (localStorage).
 */

export const FOX_TRICKS = [
  { id: "boop", name: "Boop" },
  { id: "tug", name: "Tail tug" },
  { id: "shake", name: "Shake" },
  { id: "carry", name: "Carry" },
  { id: "fling", name: "Fling" },
  { id: "flip", name: "Backflip" },
  { id: "lullaby", name: "Lullaby" },
  { id: "seek", name: "Found you" },
] as const;

export type FoxTrick = (typeof FOX_TRICKS)[number]["id"];

const KEY = "fx-fox:tricks";
const IDS: readonly string[] = FOX_TRICKS.map((t) => t.id);

/** A body poke is only a hop; the renderer reports the backflip it can earn when it starts. */
export function trickForPoke(zone: FoxZone, fox: { asleep: boolean; hider: boolean }): FoxTrick | null {
  if (fox.hider) return "seek";
  if (fox.asleep) return "lullaby";
  if (zone === "head") return "boop";
  if (zone === "tail") return "tug";
  if (zone === "paw") return "shake";
  return null;
}

/** An id this build does not know is ignored. */
export function foundTricks(store: SafeStorage): Set<FoxTrick> {
  const saved = (store.get(KEY) ?? "").split(",");
  return new Set(saved.filter((id) => IDS.includes(id)) as FoxTrick[]);
}

/** Returns the tag to show when it is new, and null when it was already found. */
export function learnTrick(store: SafeStorage, trick: FoxTrick, words: Pick<FoxMessages, "trickNames" | "trickFound" | "allTricks"> = FOX_MESSAGES): string | null {
  const found = foundTricks(store);
  if (found.has(trick)) return null;
  found.add(trick);
  store.set(KEY, FOX_TRICKS.filter((t) => found.has(t.id)).map((t) => t.id).join(","));
  const total = FOX_TRICKS.length;
  // The last tag is the one place the fox's hidden run (fox-run.ts) is hinted at.
  if (found.size === total) return words.allTricks(total, secretLabel());
  const name = words.trickNames[trick] ?? FOX_TRICKS.find((t) => t.id === trick)!.name;
  return words.trickFound(name, found.size, total);
}

/** One trick found is enough. The sign-in fox waves to them instead of peeking. */
export function hasPlayed(store: SafeStorage): boolean {
  return foundTricks(store).size > 0;
}

/**
 * Help's footer score. Null until one is found, so nobody is told there is a game before they have started playing
 * it.
 */
export function trickScore(store: SafeStorage, words: Pick<FoxMessages, "trickScore"> = FOX_MESSAGES): { found: boolean[]; label: string } | null {
  const found = foundTricks(store);
  if (!found.size) return null;
  return { found: FOX_TRICKS.map((t) => found.has(t.id)), label: words.trickScore(found.size, FOX_TRICKS.length) };
}

const HINT_KEY = "fx-fox:palette-hint";

/** A palette search that is the run's code (any case; the palette trims it). */
export const isFoxWord = (term: string) => term.toLowerCase() === secretLabel();

/** True the first time in a browser, and recorded: words from the fox come once ever. */
export function claimPaletteHint(store: SafeStorage): boolean {
  if (store.get(HINT_KEY) !== null) return false;
  store.set(HINT_KEY, "1");
  return true;
}
