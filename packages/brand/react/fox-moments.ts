import type { FoxAction } from "./fox-motion";

/**
 * The fox's grammar: what a fox on screen means, defined once. A product
 * places a fox by the moment it is marking (`<Fox moment="empty" />`,
 * `<EmptyState filtered />`) and never picks a gesture by taste, so the same
 * fox means the same thing on every page of every product:
 *
 *   empty      nothing here yet, and nothing wrong        curl (asleep)
 *   noMatches  a filter or a search matched nothing       search
 *   waiting    something is on its way (replies, a run)   listen
 *   success    you did something good                     flip
 *   error      something broke                            tumble
 *   notFound   there is nothing at this address           hide
 *   welcome    sign-in, a first hello                     wave
 *   perched    sitting on the top edge of a card, as a    peek
 *              decoration that reports nothing
 *
 * Pure and React-free, so tests/fox-moments.test.mjs reads it in Node.
 */

/** Gestures that stay in place. The site's `hero` and `star` walk across a
 *  runway the page measures for them, and there is no such runway here. */
export type FoxGesture = Exclude<FoxAction, "hero" | "star">;

export const FOX_MOMENTS = {
  empty: "curl",
  noMatches: "search",
  waiting: "listen",
  success: "flip",
  error: "tumble",
  notFound: "hide",
  welcome: "wave",
  perched: "peek",
} as const satisfies Record<string, FoxGesture>;

export type FoxMoment = keyof typeof FOX_MOMENTS;

/**
 * The fox an EmptyState (feedback.tsx) draws, or null for none. An explicit
 * choice wins: `fox` (a raw gesture, or false for no fox) and then `moment`
 * (false for no fox).
 * Then an icon, because a caller who passed one chose it over the fox. Only
 * then the default, which is what gives every empty table the right fox for
 * free: searching when a filter matched nothing, asleep otherwise.
 */
export function emptyStateFox(props: { fox?: FoxGesture | false; moment?: FoxMoment | false; filtered?: boolean; icon?: boolean }): FoxGesture | null {
  if (props.fox !== undefined) return props.fox || null;
  if (props.moment === false) return null;
  if (props.moment) return FOX_MOMENTS[props.moment];
  if (props.icon) return null;
  return FOX_MOMENTS[props.filtered ? "noMatches" : "empty"];
}
