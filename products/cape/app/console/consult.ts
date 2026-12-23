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
  closeReason: "handed-over" | "back-to-caller" | "three-way-ended" | "caller-hung-up" | "originator-lost" | "max-seconds" | "hold-cap" | "call-ended"
    | "taken-over" | null;
  owner: "me" | "other";
  ownerLostUntil: string | null;
  endsAt: string | null;
  leftBy: "me" | "other" | null;
  /**
   * The caller became this agent's. Always true for the originator. A colleague whose leg ends with it false has no wrap-up (the
   * server refuses it).
   */
  tookCall: boolean;
  targetKind: "agent" | "external";
  alerting: boolean;
  /**
   * The phone provider refused the outside number's country (`provider_country_blocked:<ISO>`); absent from an older
   * server.
   */
  refused?: string | null;
};

export const consultOpen = (view: ConsultView | null): boolean =>
  !!view && (view.state === "holding" || view.state === "offered" || view.state === "accepted" || view.state === "connected" || view.state === "conferenced");
export const consultHolds = (view: ConsultView | null) => !!view && consultOpen(view) && view.state !== "conferenced";

export type ConsultUnavailable = "unproven" | "unsupported";
export const CONSULT_UNAVAILABLE: Record<ConsultUnavailable, string> = {
  unproven: "Ask a colleague isn't on for your number yet: a test call must first prove a caller on hold can't hear you. Ask your manager.",
  unsupported: "Ask a colleague doesn't work with your phone provider.",
};
export function consultUnavailableReason(token: object): string | null {
  const why = (token as { consult?: unknown }).consult;
  return why === "unproven" || why === "unsupported" ? CONSULT_UNAVAILABLE[why] : null;
}
export const consultsOutside = (token: object): boolean => (token as { consultExternal?: unknown }).consultExternal === undefined;

export function startedView(args: { id: string; interactionId: string; role: "originator" | "target"; withName: string; note: string | null;
  state?: ConsultState; targetKind?: "agent" | "external" }): ConsultView {
  return { id: args.id, interactionId: args.interactionId, role: args.role, state: args.state ?? (args.role === "originator" ? "holding" : "accepted"),
    withName: args.withName, note: args.note, initiatedAt: new Date().toISOString(), connectedAt: null, conferencedAt: null, resolvedAt: null,
    failureCause: null, closeReason: null, owner: args.role === "originator" ? "me" : "other", ownerLostUntil: null, endsAt: null, leftBy: null,
    tookCall: args.role === "originator", targetKind: args.targetKind ?? "agent", alerting: false };
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.max(0, Math.floor(seconds % 60))).padStart(2, "0")}`;

export function consultHeadline(view: ConsultView): string {
  if (view.state === "conferenced") return `Three-way with ${view.withName}`;
  if (view.role === "target") return `${view.withName} is asking you about a caller`;
  if (view.state === "holding") return "Putting the caller on hold…";
  if (view.state === "connected") return `Talking to ${view.withName}`;
  return view.targetKind === "external" && view.alerting ? `Ringing ${view.withName}…` : `Calling ${view.withName}…`;
}

/** The band's line. `now` is Date.now() on the caller's tick: the countdowns read the server's instants. */
export function consultLine(view: ConsultView, now: number): string | null {
  const n = view.withName;
  if (consultOpen(view)) {
    if (ownerLost(view)) return `${n}'s line dropped. Press Take the caller to carry on with them yourself, or Leave call: the caller stays on hold for ${n} `
      + `to come back to, then goes back to the queue. ${clock(Math.max(0, Math.ceil((Date.parse(view.ownerLostUntil!) - now) / 1000)))} left.`;
    if (view.state === "holding") return view.targetKind === "external" ? `Putting the caller on hold. ${n} is dialled once the hold is confirmed.`
      : `Putting the caller on hold. ${n} is asked once the hold is confirmed.`;
    // Leaving a three-way with an outside party hands the caller to it, so it is said before anyone presses it.
    if (view.state === "conferenced") return "The caller, you and " + n + " can all hear each other." + (view.targetKind === "external" && view.role === "originator"
      ? ` Leaving hands the caller to ${n}.` : "");
    if (view.role === "target") return `${n} wants to talk to you first. The caller is on hold and can't hear either of you.`;
    if (view.state === "connected") return `${n} is on the line with you. The caller is on hold and can't hear either of you. Pass the call to ${n}, or take the caller back.`;
    if (view.targetKind === "external" && !view.alerting) return `Calling ${n}. The caller is on hold.`;
    return `Ringing ${n}. The caller is on hold.`;
  }
  return consultEndedLine(view);
}

function blockedLine(refused: string | null | undefined): string {
  const country = blockedCountryOf(refused);
  return country === undefined ? "" : `The phone provider blocks calls to ${country ? countryName(country) : "that country"} from this account, so a manager must allow it there. `;
}

export function consultEndedLine(view: ConsultView): string | null {
  const n = view.withName;
  if (view.state === "failed") {
    if (view.role === "target") return view.failureCause === "target-left" ? "You left before taking the caller." : null;
    if (view.failureCause === "hold-failed") return "The caller couldn't be put on hold. Try again.";
    const why = view.targetKind === "external"
      ? (view.failureCause === "refused" ? `${n} is busy.` : view.failureCause === "target-left" ? `${n} hung up.`
        : view.failureCause === "setup" ? `${blockedLine(view.refused)}The call to ${n} didn't go through.` : `${n} didn't answer.`)
      : view.failureCause === "refused" ? `${n} declined.` : view.failureCause === "target-left" ? `${n} left.` : `${n} didn't answer.`;
    return `${why} The caller is still on hold: press Resume to talk to them.`;
  }
  switch (view.closeReason) {
    case "caller-hung-up": return "The caller hung up while you were asking a colleague.";
    case "call-ended": return view.role === "target" ? `${n}'s call ended.` : null;
    case "taken-over": return view.role === "target" ? "You took the caller." : `Your line dropped, so ${n} took the caller.`;
    case "handed-over": return view.role === "target" ? `${n} handed the caller to you.` : `You handed the caller to ${n}.`;
    case "back-to-caller": return view.role === "target" ? `${n} went back to the caller.` : null;
    case "max-seconds": return view.role === "target" ? `Asking a colleague is limited to 5 minutes, so ${n} went back to the caller.`
      : view.targetKind === "external" ? `Asking a colleague has a time limit, so the call to ${n} ended and you're back with the caller.`
      : "Asking a colleague is limited to 5 minutes, so you're back with the caller.";
    case "three-way-ended": return view.leftBy === "me" ? `You left the call. ${n} has the caller.` : `${n} left the call. The caller is yours.`;
    case "originator-lost": return view.role === "target" ? `${n}'s line dropped, so the call is yours.`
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
  // An outside consult that ended with her line leaves the caller held for her to re-attach to: not her wrap-up.
  if (view.closeReason === "originator-lost" && view.targetKind === "external") return false;
  return view.closeReason === "handed-over" || view.closeReason === "originator-lost" || view.closeReason === "taken-over"
    || (view.closeReason === "three-way-ended" && view.leftBy === "me");
}

export const ownerLost = (view: ConsultView | null) => !!view && view.role === "target" && !!view.ownerLostUntil
  && (view.state === "connected" || view.state === "conferenced");

/** A wrap-up only once the caller was hers (`tookCall`); a colleague who only advised goes straight back to Available. */
export const consultWrapsUp = (view: ConsultView) => view.role === "originator" || view.tookCall;

export const CONSULT_WORDS = {
  form: "Ask a colleague",
  title: "Ask a colleague",
  intro: "The caller goes on hold while you talk. Then pass the call to them, talk all three together, or take the caller back.",
  action: "Call them",
  cancel: "Cancel",
  pending: "Calling your colleague…",
  group: "Ask",
  note: "Note for them (optional)",
  search: "Search colleagues",
  external: (label: string) => `The caller hears hold music while you call ${label}. Talk to them first, then pass the call, talk all three together, or take the caller back.`,
};
export const CONSULT_OUTSIDE_WORDS = { ...CONSULT_WORDS, title: "Ask someone first", intro: "Call a colleague or a saved outside number while the caller is on hold. Then pass the call, talk all three together, or take the caller back.",
  search: "Search colleagues and numbers", pending: "Calling…" };
