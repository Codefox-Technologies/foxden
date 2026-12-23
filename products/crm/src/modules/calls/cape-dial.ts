/**
 * Fennec never places a Cape call: the button opens Cape's hand-off window and the agent presses Call
 * there, because a link that dialled by itself would let any page make Cape ring somebody. Client-safe:
 * the caller resolves the flags and the origin on the server.
 */

/** One named window, so pressing the button again reuses it. */
export const CAPE_DIAL_WINDOW = "cape-dial";

const E164 = /^\+[1-9]\d{6,14}$/;

/** Null when no button should be drawn. */
export function capeDialHref(input: {
  capeOrigin: string | null;
  e164: string;
  contactId: string;
  /** A do-not-call contact gets no button at all, the same rule as decideCall. */
  doNotCall: boolean;
}): string | null {
  if (input.doNotCall || !E164.test(input.e164)) return null;
  if (!input.capeOrigin || !/^https?:\/\//i.test(input.capeOrigin)) return null;
  const url = new URL("/console/dial", input.capeOrigin);
  url.searchParams.set("to", input.e164);
  url.searchParams.set("contact", input.contactId);
  return url.toString();
}

export type CloudTalkMode = "api" | "desktop";
export type CallButtonMode = "cape" | CloudTalkMode | `cape+${CloudTalkMode}` | "off";

/**
 * With `features.capeDial()` Cape's button is on every number, and an instance that also has CloudTalk
 * keeps its button beside it, so a rep can still call from a line Cape does not have. With the Cape link
 * on for logging alone, CloudTalk's modes are unchanged.
 */
export function callButtonMode(flags: { capeDial: boolean; cloudtalk: boolean; cloudtalkApi: boolean }): CallButtonMode {
  const cloudtalk: CloudTalkMode | null = flags.cloudtalk ? (flags.cloudtalkApi ? "api" : "desktop") : null;
  if (flags.capeDial) return cloudtalk ? `cape+${cloudtalk}` : "cape";
  return cloudtalk ?? "off";
}

export function withCape(mode: CallButtonMode): boolean {
  return mode === "cape" || mode.startsWith("cape+");
}

/** Null when the mode offers no CloudTalk button. */
export function cloudtalkOf(mode: CallButtonMode): CloudTalkMode | null {
  if (mode === "api" || mode === "desktop") return mode;
  return mode.startsWith("cape+") ? (mode.slice("cape+".length) as CloudTalkMode) : null;
}
