import type { SafeStorage } from "./storage";
import type { FoxZone } from "./fox-interact";
import { secretLabel } from "./fox-run.ts";
import { FOX_MESSAGES, type FoxMessages } from "./messages/fox.ts";

/**
 * The fox's game: eight tricks to find by playing with it. Nothing tells you
 * they exist. The first time you pull one off, a small tag rises over the fox
 * ("Boop, 1 of 8") and fades; after that the trick plays with no tag at all,
 * so the fox never says anything you did not just ask it for, and a product
 * page can never be interrupted by it. Progress is remembered per browser,
 * per product (it lives in that origin's localStorage).
 *
 * Pure, with the storage passed in, so tests/fox-game.test.mjs drives it
 * without a DOM; Fox.tsx decides when a trick happened and shows the tag.
 * The words are messages.fox, passed in as the last argument.
 */

export const FOX_TRICKS = [
  { id: "boop", name: "Boop" }, // click its head
  { id: "tug", name: "Tail tug" }, // click its tail
  { id: "shake", name: "Shake" }, // click its front paw
  { id: "carry", name: "Carry" }, // pick it up and move it
  { id: "fling", name: "Fling" }, // let go of it mid-swing
  { id: "flip", name: "Backflip" }, // poke its body, fast, until it flips
  { id: "lullaby", name: "Lullaby" }, // poke a sleeping fox
  { id: "seek", name: "Found you" }, // click a fox hiding behind an edge
] as const;

export type FoxTrick = (typeof FOX_TRICKS)[number]["id"];

const KEY = "fx-fox:tricks";
const IDS: readonly string[] = FOX_TRICKS.map((t) => t.id);

/** Which trick a click was, if any. A body poke is only a hop; the backflip
 *  it can earn is reported by the renderer when it starts. */
export function trickForPoke(zone: FoxZone, fox: { asleep: boolean; hider: boolean }): FoxTrick | null {
  if (fox.hider) return "seek";
  if (fox.asleep) return "lullaby";
  if (zone === "head") return "boop";
  if (zone === "tail") return "tug";
  if (zone === "paw") return "shake";
  return null;
}

/** The tricks found so far in this browser. An id an old build wrote and this
 *  one does not know is ignored. */
export function foundTricks(store: SafeStorage): Set<FoxTrick> {
  const saved = (store.get(KEY) ?? "").split(",");
  return new Set(saved.filter((id) => IDS.includes(id)) as FoxTrick[]);
}

/**
 * Records `trick`. Returns the tag to show when it is new, and null when it
 * was already found, so a trick announces itself once and never again.
 */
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

/** Whether anybody has played with the fox in this browser: one trick found
 *  is enough. The sign-in fox (SignInScreen.tsx) waves to them instead of
 *  peeking, because it remembers them. */
export function hasPlayed(store: SafeStorage): boolean {
  return foundTricks(store).size > 0;
}

/**
 * Help's footer score (Help.tsx): a mark per trick, in order, filled when
 * found, and the line its tooltip reads. Null until one is found, so nobody
 * is told there is a game before they have started playing it.
 */
export function trickScore(store: SafeStorage, words: Pick<FoxMessages, "trickScore"> = FOX_MESSAGES): { found: boolean[]; label: string } | null {
  const found = foundTricks(store);
  if (!found.size) return null;
  return { found: FOX_TRICKS.map((t) => found.has(t.id)), label: words.trickScore(found.size, FOX_TRICKS.length) };
}

const HINT_KEY = "fx-fox:palette-hint";

/** A palette search that is the run's code (any case; the palette trims it). */
export const isFoxWord = (term: string) => term.toLowerCase() === secretLabel();

/** The palette's empty line for that search, the second and last hint at the run. */
export const PALETTE_HINT = FOX_MESSAGES.paletteHint(secretLabel());

/**
 * Whether the palette may say PALETTE_HINT now. Words from the fox come once
 * ever, so this answers true the first time in a browser and records it;
 * every search after that gets the palette's ordinary empty line.
 */
export function claimPaletteHint(store: SafeStorage): boolean {
  if (store.get(HINT_KEY) !== null) return false;
  store.set(HINT_KEY, "1");
  return true;
}
