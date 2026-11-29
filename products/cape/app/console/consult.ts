/**
 * Stage 5c (plan 04 Phase 2): a consult — the agent talks to a colleague in the caller's own room while the caller is on
 * hold, then hands the caller over, makes it a three-way call, or goes back to the caller. This file is the console's
 * side of the server's `ConsultView` (`GET /api/agent/status` `consult`) and every word the console says about one, so
 * the band, the keys and the wrap-up line read the same facts the same way. Pure: no React, no fetch.
 */
import { blockedCountryOf, countryName } from "@/lib/outbound/rule-words";

/** `holding`: the consult waits for the provider to confirm the caller's hold; the colleague is not asked until it does. */
export type ConsultState = "holding" | "offered" | "accepted" | "connected" | "conferenced" | "completed" | "cancelled" | "failed";
export type ConsultView = {
  id: string;
  interactionId: string;
  role: "originator" | "target";
  state: ConsultState;
  withName: string;
  note: string | null;
  initiatedAt: string;
  connectedAt: string | null;
  conferencedAt: string | null;
  resolvedAt: string | null;
  /** `hold-failed`: the caller was never held for it, and nobody was asked. */
  failureCause: "setup" | "no-answer" | "refused" | "connect" | "target-left" | "hold-failed" | null;
  /** `call-ended`: the ask was withdrawn because the call ended; `taken-over`: the colleague took the caller while the owner's line was down. */
  closeReason: "handed-over" | "back-to-caller" | "three-way-ended" | "caller-hung-up" | "originator-lost" | "max-seconds" | "hold-cap" | "call-ended"
    | "taken-over" | null;
  owner: "me" | "other";
  ownerLostUntil: string | null;
  endsAt: string | null;
  leftBy: "me" | "other" | null;
  /**
   * Ruling I2: the caller became this agent's — handed over, a three-way, taken over, or the owner's window ran out with
   * her in the room. Always true for the originator. A colleague whose leg ends with it false has no wrap-up: her console
   * goes straight back to Available (the server refuses her wrap-up then).
   */
  tookCall: boolean;
  /** Stage 5f: a colleague, or an allowlisted outside number (`withName` is then its label). */
  targetKind: "agent" | "external";
  /** Stage 5f: the outside number's phone is ringing — "Ringing", not just "Calling". */
  alerting: boolean;
  /** The phone provider refused the outside number's country (`provider_country_blocked:<ISO>`); absent from an older server. */
  refused?: string | null;
};

/** Offered … conferenced: a consult still going on (the server's "one open consult per call"). */
export const consultOpen = (view: ConsultView | null): boolean =>
  !!view && (view.state === "holding" || view.state === "offered" || view.state === "accepted" || view.state === "connected" || view.state === "conferenced");
/** The caller is on hold for it: open and not (yet) a three-way. */
export const consultHolds = (view: ConsultView | null) => !!view && consultOpen(view) && view.state !== "conferenced";

/** The device token's `consult` (absent = available): why the Consult key is off on this line. */
export type ConsultUnavailable = "unproven" | "unsupported";
export const CONSULT_UNAVAILABLE: Record<ConsultUnavailable, string> = {
  unproven: "Consult isn't on for this line yet: a test call must first prove a caller on hold can't hear you.",
  unsupported: "Consult isn't available on this line.",
};
export function consultUnavailableReason(token: object): string | null {
  const why = (token as { consult?: unknown }).consult;
  return why === "unproven" || why === "unsupported" ? CONSULT_UNAVAILABLE[why] : null;
}
/** Stage 5f: the device token's `consultExternal` (absent = available) — whether the consult picker offers outside numbers. */
export const consultsOutside = (token: object): boolean => (token as { consultExternal?: unknown }).consultExternal === undefined;

/** What the console optimistically shows between its own request and the next status read. */
export function startedView(args: { id: string; interactionId: string; role: "originator" | "target"; withName: string; note: string | null;
  state?: ConsultState; targetKind?: "agent" | "external" }): ConsultView {
  return { id: args.id, interactionId: args.interactionId, role: args.role, state: args.state ?? (args.role === "originator" ? "holding" : "accepted"),
    withName: args.withName, note: args.note, initiatedAt: new Date().toISOString(), connectedAt: null, conferencedAt: null, resolvedAt: null,
    failureCause: null, closeReason: null, owner: args.role === "originator" ? "me" : "other", ownerLostUntil: null, endsAt: null, leftBy: null,
    tookCall: args.role === "originator", targetKind: args.targetKind ?? "agent", alerting: false };
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.max(0, Math.floor(seconds % 60))).padStart(2, "0")}`;

/** The call's kicker while a consult is open: who this console is talking to. */
export function consultHeadline(view: ConsultView): string {
  if (view.state === "conferenced") return `Three-way with ${view.withName}`;
  if (view.role === "target") return `Consult with ${view.withName}`;
  if (view.state === "holding") return "Putting the caller on hold…";
  if (view.state === "connected") return `Talking to ${view.withName}`;
  // Stage 5f: an outside number says when its phone is actually ringing.
  return view.targetKind === "external" && view.alerting ? `Ringing ${view.withName}…` : `Calling ${view.withName}…`;
}

/**
 * The band's line: what is happening now, or — once it is over and this console is still on the call — how it ended.
 * `now` is Date.now() on the caller's tick (the countdowns read the server's instants).
 */
export function consultLine(view: ConsultView, now: number): string | null {
  const n = view.withName;
  if (consultOpen(view)) {
    // Ruling I1: the owner's line dropped — the colleague takes the caller, or leaves them held for the owner to come back to.
    if (ownerLost(view)) return `${n}'s line dropped. Take the caller to carry on with them yourself, or Leave call; the caller stays on hold for ${n} `
      + `to come back to, then goes back to the queue. ${clock(Math.max(0, Math.ceil((Date.parse(view.ownerLostUntil!) - now) / 1000)))} left.`;
    if (view.state === "holding") return view.targetKind === "external" ? `Putting the caller on hold. ${n} is dialled once the hold is confirmed.`
      : `Putting the caller on hold. ${n} is asked once the hold is confirmed.`;
    // 5f review M6: leaving a three-way with an outside party hands the caller to it — said before anyone presses it.
    if (view.state === "conferenced") return "The caller, you and " + n + " can all hear each other." + (view.targetKind === "external" && view.role === "originator"
      ? ` Leaving hands the caller to ${n}.` : "");
    if (view.role === "target") return `${n} wants to talk to you first. The caller is on hold and can't hear either of you.`;
    if (view.state === "connected") return `${n} is on the line. The caller is on hold and can't hear either of you.`;
    if (view.targetKind === "external" && !view.alerting) return `Calling ${n}. The caller is on hold.`;
    return `Ringing ${n}. The caller is on hold.`;
  }
  return consultEndedLine(view);
}

/** An outside number the phone provider refused for its country (Twilio's geo permissions) says so first. */
export function blockedLine(refused: string | null | undefined): string {
  const country = blockedCountryOf(refused);
  return country === undefined ? "" : `The phone provider blocks calls to ${country ? countryName(country) : "that country"} from this account, so a manager must allow it there. `;
}

/** How a consult ended, in this console's words — said on the call, or on its wrap-up when it ended this agent's part. */
export function consultEndedLine(view: ConsultView): string | null {
  const n = view.withName;
  if (view.state === "failed") {
    if (view.role === "target") return view.failureCause === "target-left" ? "You left the consult." : null;
    if (view.failureCause === "hold-failed") return "The caller couldn't be put on hold. Try again.";
    // Stage 5f: an outside number's own outcomes — busy, rang out, hung up, or the call never went through.
    const why = view.targetKind === "external"
      ? (view.failureCause === "refused" ? `${n} is busy.` : view.failureCause === "target-left" ? `${n} hung up.`
        : view.failureCause === "setup" ? `${blockedLine(view.refused)}The call to ${n} didn't go through.` : `${n} didn't answer.`)
      : view.failureCause === "refused" ? `${n} declined.` : view.failureCause === "target-left" ? `${n} left.` : `${n} didn't answer.`;
    return `${why} The caller is still on hold. Press Resume.`;
  }
  switch (view.closeReason) {
    case "caller-hung-up": return "The caller hung up during your consult.";
    case "call-ended": return view.role === "target" ? `${n}'s call ended.` : null;
    case "taken-over": return view.role === "target" ? "You took the caller." : `Your line dropped, so ${n} took the caller.`;
    case "handed-over": return view.role === "target" ? `${n} handed the caller to you.` : `You handed the caller to ${n}.`;
    case "back-to-caller": return view.role === "target" ? `${n} went back to the caller.` : null;
    case "max-seconds": return view.role === "target" ? `The consult reached 5 minutes, so ${n} went back to the caller.`
      : view.targetKind === "external" ? `The consult reached its time limit, so the call to ${n} ended and you're back with the caller.`
      : "The consult reached 5 minutes, so you're back with the caller.";
    case "three-way-ended": return view.leftBy === "me" ? `You left the call. ${n} has the caller.` : `${n} left the call. The caller is yours.`;
    case "originator-lost": return view.role === "target" ? `${n}'s line dropped, so the call is yours.`
      // Stage 5f: nobody is left with a stranger — the outside call ended, and the caller waits on hold for this agent.
      : view.targetKind === "external" ? `Your line dropped, so the call to ${n} ended. The caller is on hold.` : `Your line dropped, so ${n} has the caller.`;
    case "hold-cap": return "The caller was on hold for an hour, so they went back to the queue.";
    default: return null;
  }
}

/** Whether this console's own leg is over because of how the consult went (it goes to wrap-up, never "Reconnecting"). */
export function consultEndedMyPart(view: ConsultView): boolean {
  if (consultOpen(view)) return false;
  if (view.closeReason === "caller-hung-up" || view.closeReason === "hold-cap" || view.closeReason === "call-ended") return true;
  if (view.role === "target") return view.state === "failed" || view.closeReason === "back-to-caller" || view.closeReason === "max-seconds"
    || (view.closeReason === "three-way-ended" && view.leftBy === "me");
  // Stage 5f: an outside consult that ended with her line leaves the caller held for her to re-attach to — not her wrap-up.
  if (view.closeReason === "originator-lost" && view.targetKind === "external") return false;
  return view.closeReason === "handed-over" || view.closeReason === "originator-lost" || view.closeReason === "taken-over"
    || (view.closeReason === "three-way-ended" && view.leftBy === "me");
}

/** Ruling I1: the colleague is in the room and the owner's line is down — Take the caller, or Leave call. */
export const ownerLost = (view: ConsultView | null) => !!view && view.role === "target" && !!view.ownerLostUntil
  && (view.state === "connected" || view.state === "conferenced");

/**
 * Ruling I2: where this console goes when its part ends — a wrap-up only once the caller was hers (`tookCall`); a colleague
 * who only advised goes straight back to Available, with the line said politely.
 */
export const consultWrapsUp = (view: ConsultView) => view.role === "originator" || view.tookCall;

/** The consult sheet's words (stage 1e's picker, `words`). Stage 5f: `external` is said under the list when an outside number is chosen. */
export const CONSULT_WORDS = {
  form: "Consult a colleague",
  title: "Consult a colleague",
  intro: "The caller goes on hold while you talk. Then hand them over, make it three-way, or go back.",
  action: "Start consult",
  cancel: "Cancel consult",
  pending: "Calling your colleague…",
  group: "Consult with",
  note: "Consult note (optional)",
  search: "Search agents",
  external: (label: string) => `The caller hears hold music while you call ${label}. Talk to them first, then hand the caller over, make it three-way, or go back.`,
};
/** Stage 5f: the same sheet where the line can also call an approved outside number. */
export const CONSULT_OUTSIDE_WORDS = { ...CONSULT_WORDS, title: "Consult first", intro: "Call a colleague or an approved outside number while the caller is on hold. Then hand them over, make it three-way, or go back.",
  search: "Search agents and numbers", pending: "Calling…" };
