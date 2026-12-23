import type { FoxAction } from "./fox-motion";

/**
 * What a fox on screen means. Place a fox by the moment it marks, never a gesture by taste, so it means the same
 * on every page:
 * empty: nothing here yet, and nothing wrong
 * noMatches: a filter or a search matched nothing
 * waiting: something is on its way
 * success: you did something good
 * error: something broke
 * notFound: there is nothing at this address
 * welcome: sign-in, a first hello
 * perched: decoration that reports nothing
 */

/** `hero` and `star` need a runway the page measures, and there is none here. */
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
 * Null for none. An explicit choice wins: `fox`, then `moment` (false for no fox); then an icon, because a caller
 * who passed one chose it over the fox; then searching when a filter matched nothing, asleep otherwise.
 */
export function emptyStateFox(props: { fox?: FoxGesture | false; moment?: FoxMoment | false; filtered?: boolean; icon?: boolean }): FoxGesture | null {
  if (props.fox !== undefined) return props.fox || null;
  if (props.moment === false) return null;
  if (props.moment) return FOX_MOMENTS[props.moment];
  if (props.icon) return null;
  return FOX_MOMENTS[props.filtered ? "noMatches" : "empty"];
}
