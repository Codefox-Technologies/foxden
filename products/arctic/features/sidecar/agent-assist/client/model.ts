/**
 * Agent Assist's client-side model: the wire types the panel consumes and the
 * pure helpers behind the NOW card. Everything unit-testable lives here — the
 * component stays a thin renderer (e2e covers it), because the vitest include
 * takes `.test.ts` only.
 */

import { adminRefusal } from "@/lib/ai-error-messages";
import type { MeetingStatus } from "@/lib/types";

export type AssistCardStatus = "active" | "replaced" | "dismissed" | "useful";

/** A card as the GET projection serves it: the stored row plus the read-time pack join. */
export interface AssistCard {
  id: string;
  factId: string;
  headline: string;
  evidence: string | null;
  triggerSeq: number;
  latencyMs: number;
  status: AssistCardStatus;
  createdAt: string;
  /** Curated pack entry body, joined verbatim at read time; null if the pack entry is gone. */
  packBody: string | null;
  /** Who decided the card: "jev" | "ai" | "local"; absent/null on older cards and servers. */
  provider?: "jev" | "ai" | "local" | null;
}

/** agent-assist-jev's closed call-type enum — mirrors server/call-type.ts. */
export type CallType = "sales_discovery" | "client_delivery" | "internal_standup" | "other";
/** 'prior' = computed from meeting data, 'jev' = read from the transcript, 'user' = the rep chose. */
export type CallTypeSource = "prior" | "jev" | "user";

export interface AssistState {
  armed: boolean;
  runCount: number;
  lastErrorCode: string | null;
  /** Per-call pass cap, when the server reports it (optional: older servers omit it). */
  runCap?: number | null;
  /** Server's view that the meeting has ended (it then reads unarmed and refuses arm). */
  ended?: boolean;
  /** agent-assist-jev is on: the call-type chip and the help button exist. */
  jev?: boolean;
  callType?: CallType | null;
  callTypeSource?: CallTypeSource | null;
  /** Codefox Admin → Usage (lib/ai-error-messages.ts adminUsageUrl), linked beside Admin's refusals. */
  adminUsageUrl?: string | null;
}

/** The help lane's outcome, on the POST {type:"help"} response only. */
export interface AssistHelpOutcome {
  card: AssistCard | null;
  reason: "no_pack_answer" | null;
}

/** The route's response envelope for both GET and POST. */
export interface AgentAssistSnapshot {
  state: AssistState | null;
  cards: AssistCard[];
  /** Per-call pass cap, if the server reports it at the envelope level. */
  runCap?: number | null;
  help?: AssistHelpOutcome;
}

/** Closed wire protocol — mirrors the server's parser exactly. */
export type AgentAssistPostRequest =
  | { type: "arm" }
  | { type: "disarm" }
  | { type: "card"; cardId: string; action: "useful" | "dismissed" }
  | { type: "help" }
  | { type: "set_call_type"; callType: CallType };

/**
 * The one card NOW shows: the newest `active` card. Handled and superseded
 * cards (`replaced`/`dismissed`/`useful`) never resurface, no matter how
 * recent. Ties on createdAt (same-millisecond writes) fall to the higher
 * triggerSeq — later in the transcript wins.
 */
export function activeCard(cards: AssistCard[]): AssistCard | null {
  let newest: AssistCard | null = null;
  for (const card of cards) {
    if (card.status !== "active") continue;
    if (!newest) {
      newest = card;
      continue;
    }
    const byTime = Date.parse(card.createdAt) - Date.parse(newest.createdAt);
    if (byTime > 0 || (byTime === 0 && card.triggerSeq > newest.triggerSeq)) newest = card;
  }
  return newest;
}

/**
 * Glanceable age: seconds under a minute ("12s ago"), whole minutes after
 * ("2m ago"). Clock skew and unparseable timestamps clamp to "0s ago" — an age
 * label must never show negative time or NaN mid-call.
 */
export function cardAgeLabel(createdAt: string, now: number): string {
  const elapsedMs = now - Date.parse(createdAt);
  const seconds = Number.isFinite(elapsedMs) ? Math.max(0, Math.floor(elapsedMs / 1000)) : 0;
  if (seconds < 60) return `${seconds}s ago`;
  return `${Math.floor(seconds / 60)}m ago`;
}

/** A card this old is marked stale; it may no longer match the conversation. */
export const CARD_STALE_MS = 2 * 60_000;
/** A card this old leaves the NOW slot entirely. */
export const CARD_EXPIRE_MS = 5 * 60_000;

export type CardFreshness = "fresh" | "stale" | "expired";

/**
 * Cards are answers to something the prospect just said; after a couple of
 * minutes the conversation has usually moved on. Skew and unparseable
 * timestamps read as fresh — better a slightly old card than a vanished one.
 */
export function cardFreshness(createdAt: string, now: number): CardFreshness {
  const elapsedMs = now - Date.parse(createdAt);
  if (!Number.isFinite(elapsedMs) || elapsedMs < CARD_STALE_MS) return "fresh";
  return elapsedMs < CARD_EXPIRE_MS ? "stale" : "expired";
}

/** The card NOW actually renders: the active card, unless it expired or the call is over. */
export function visibleCard(cards: AssistCard[], now: number, ended: boolean): AssistCard | null {
  if (ended) return null;
  const card = activeCard(cards);
  if (!card || cardFreshness(card.createdAt, now) === "expired") return null;
  return card;
}

const ENDED_STATUSES: readonly MeetingStatus[] = ["done", "failed", "cancelled", "not_recorded"];

/** Terminal meeting statuses: live cards have nothing left to listen to. */
export function isMeetingEnded(status: MeetingStatus): boolean {
  return ENDED_STATUSES.includes(status);
}

/** Mirrors the pump's code for the per-call run cap (server/pump.ts). */
export const RUN_CAP_CODE = "assist_run_cap";

/** Known pump error codes in plain words; anything else falls back to generic. */
const ERROR_TEXT: Record<string, string> = {
  assist_provider_failed: "AI provider error",
  assist_output_malformed: "AI returned an unreadable answer",
  assist_bad_shape: "AI returned an unexpected answer",
};

export type AssistStatusKind =
  | "listening"
  | "no-transcript"
  | "error"
  | "capped"
  | "ended"
  | "quiet"
  | "fallback";

export interface AssistStatus {
  kind: AssistStatusKind;
  text: string;
  /** Codefox Admin refused the pass: the panel links Admin → Usage beside the words. */
  adminRefusal?: boolean;
}

export interface AssistStatusInput {
  armed: boolean;
  runCount: number;
  lastErrorCode: string | null;
  runCap: number | null | undefined;
  /** Undefined when the panel can't tell; the hint is then skipped. */
  transcriptStarted: boolean | undefined;
  ended: boolean;
  /** agent-assist-jev's call type in force; absent when Jev is off. */
  callType?: CallType | null;
}

/** Mirrors the pump's `jev_fallback:<why>` codes (server/decide.ts). */
const JEV_FALLBACK = /^jev_fallback:/;

const QUIET_TEXT: Record<Exclude<CallType, "sales_discovery">, string> = {
  internal_standup: "Internal call: cards are quiet. Ask for help any time.",
  client_delivery: "Client delivery call: cards are quiet. Ask for help any time.",
  other: "Cards are quiet on this call. Ask for help any time.",
};

/**
 * The one-line status under the toggle while live cards are on. Precedence:
 * call over → capped → last pass failed → quiet call type → Jev fell back →
 * no transcript yet → listening. A successful pass clears lastErrorCode
 * server-side, so an error line here is always the most recent outcome. A
 * `jev_fallback:` code is not a failure — the backup model decided — so it
 * reads as a note, and a quiet call (which runs no passes once settled) wins
 * over it.
 */
export function assistStatus(input: AssistStatusInput): AssistStatus | null {
  if (!input.armed) return null;
  if (input.ended) return { kind: "ended", text: "Call ended: live cards are off for this call." };
  const capped =
    input.lastErrorCode === RUN_CAP_CODE ||
    (typeof input.runCap === "number" && input.runCap > 0 && input.runCount >= input.runCap);
  if (capped) return { kind: "capped", text: "Stopped: reached the per-call limit." };
  const fallback = !!input.lastErrorCode && JEV_FALLBACK.test(input.lastErrorCode);
  if (input.lastErrorCode && !fallback) {
    // Codefox Admin refusing Arctic (`admin_<status>:<reason>`) is said in
    // Admin's words, which name where it is changed; a retry changes nothing.
    const refusal = adminRefusal(input.lastErrorCode);
    if (refusal) return { kind: "error", text: `${refusal} Still listening.`, adminRefusal: true };
    const human = ERROR_TEXT[input.lastErrorCode] ?? "something went wrong";
    return { kind: "error", text: `Last attempt failed: ${human} (${input.lastErrorCode}): still listening` };
  }
  if (input.callType && input.callType !== "sales_discovery" && input.callType in QUIET_TEXT) {
    return { kind: "quiet", text: QUIET_TEXT[input.callType] };
  }
  if (fallback) {
    return {
      kind: "fallback",
      text: `Listening on the backup model: fast decisions are unavailable (${input.lastErrorCode}).`,
    };
  }
  if (input.transcriptStarted === false) {
    return { kind: "no-transcript", text: "No transcript yet: is the notetaker in the call?" };
  }
  return {
    kind: "listening",
    text: "Listening: a card appears when pricing, security, or similar comes up.",
  };
}

/** Mirrors the help lane's per-meeting bounds (server/help.ts), served as 429s. */
const HELP_LIMIT_MESSAGES: Record<string, string> = {
  assist_help_busy: "Still working on the last one…",
  assist_help_too_soon: "Give it a second…",
  assist_help_capped: "Help limit reached for this call.",
};

/** Plain-words message for a failed mutation. 403 is handled separately (read-only mode). */
export function actionErrorMessage(
  kind: "arm" | "disarm" | "card" | "help" | "set_call_type",
  status: number,
  code: string | null,
): string {
  if (kind === "arm" && status === 409) {
    return "This call has ended: live cards only run during a call.";
  }
  if (kind === "help" && status === 409) {
    return "This call has ended: help is only available during a call.";
  }
  if (kind === "help" && status === 429 && code && Object.hasOwn(HELP_LIMIT_MESSAGES, code)) {
    return HELP_LIMIT_MESSAGES[code];
  }
  // Codefox Admin refusing the press: its words, not "try again", which would not help.
  const refusal = kind === "help" && code ? adminRefusal(code) : null;
  if (refusal) return refusal;
  if (kind === "help") return "Couldn’t get help right now. Try again.";
  if (kind === "set_call_type") return "Couldn’t change the call type. Try again.";
  if (kind === "arm") return "Couldn’t turn on live cards. Try again.";
  if (kind === "disarm") return "Couldn’t turn off live cards. Try again.";
  return "Couldn’t save that. It will catch up on the next update.";
}

/** Menu order: the common case first. Labels are the chip's words. */
export const CALL_TYPE_OPTIONS: ReadonlyArray<{ value: CallType; label: string }> = [
  { value: "sales_discovery", label: "Sales call" },
  { value: "internal_standup", label: "Internal" },
  { value: "client_delivery", label: "Client delivery" },
  { value: "other", label: "Other" },
];

/**
 * The header chip: the call type in words, and whether the rep set it or it
 * was detected (from the invite, or by Jev from the talk). Null hides it.
 */
export function callTypeChip(
  callType: CallType | null | undefined,
  source: CallTypeSource | null | undefined,
): { label: string; provenance: "(detected)" | "(set by you)" } | null {
  const option = CALL_TYPE_OPTIONS.find((o) => o.value === callType);
  if (!option) return null;
  return { label: option.label, provenance: source === "user" ? "(set by you)" : "(detected)" };
}

/**
 * "I need help" is offered whenever the rep could use it: Jev on, the viewer
 * operates this meeting, the call is live. Deliberately NOT tied to arming —
 * it is the way in on a call whose automatic cards are off or quiet.
 */
export function canAskForHelp(input: {
  jev: boolean;
  canOperate: boolean;
  ended: boolean;
  loaded: boolean;
}): boolean {
  return input.jev && input.canOperate && !input.ended && input.loaded;
}

/** What to say after a press: a card speaks for itself; a miss is acknowledged. */
export function helpResultMessage(help: AssistHelpOutcome | undefined): string | null {
  if (!help || help.card) return null;
  return "Nothing in the pack answers that: noted for follow-up.";
}
