/**
 * "Call with Cape" (stage 9 P4, D26). Fennec never places a Cape call: the button opens Cape's small hand-off window,
 * which passes the number and the contact to the agent's open console tab, and the agent presses Call once. A link
 * that dialled by itself would let any page that can open a URL make Cape ring somebody.
 *
 * Client-safe (no server imports): the caller resolves the flags and the origin on the server.
 */

/** One named window, so pressing the button again reuses it instead of piling up tabs. */
export const CAPE_DIAL_WINDOW = "cape-dial";

const E164 = /^\+[1-9]\d{6,14}$/;

/** Cape's hand-off page for this number and contact, or null when no button should be drawn. */
export function capeDialHref(input: {
  capeOrigin: string | null;
  e164: string;
  contactId: string;
  /** decideCall's DNC-first rule: a do-not-call contact gets no button at all. */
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
 * "Call with Cape" switched on (`features.capeDial()`) puts Cape's button on every number. (Bastian,
 * #cape-calls: dial straight from the CRM, as with CloudTalk) an instance that also has CloudTalk keeps CloudTalk's
 * button beside it — `cape+api` / `cape+desktop`, each labelled with its dialler — so a rep can still call from a line
 * Cape doesn't have (a UK number). With the Cape link on for logging alone (review F6 I-3), CloudTalk's modes are unchanged.
 */
export function callButtonMode(flags: { capeDial: boolean; cloudtalk: boolean; cloudtalkApi: boolean }): CallButtonMode {
  const cloudtalk: CloudTalkMode | null = flags.cloudtalk ? (flags.cloudtalkApi ? "api" : "desktop") : null;
  if (flags.capeDial) return cloudtalk ? `cape+${cloudtalk}` : "cape";
  return cloudtalk ?? "off";
}

/** Whether a mode offers Cape's button. */
export function withCape(mode: CallButtonMode): boolean {
  return mode === "cape" || mode.startsWith("cape+");
}

/** CloudTalk's part of a mode, or null when it offers no CloudTalk button. */
export function cloudtalkOf(mode: CallButtonMode): CloudTalkMode | null {
  if (mode === "api" || mode === "desktop") return mode;
  return mode.startsWith("cape+") ? (mode.slice("cape+".length) as CloudTalkMode) : null;
}
