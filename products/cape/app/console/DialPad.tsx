"use client";

import { PhoneMissed, PhoneOff, RotateCcw } from "lucide-react";
import { blockedCountryOf, countryBlockedWords, homeRuleWords, RULE_WORDS } from "@/lib/outbound/rule-words";
import Linked from "../components/Linked";
import { knownRefusal } from "./refusals";
import { Button } from "@/packages/brand/react/controls";
import styles from "./DialPad.module.css";

export type OutboundCall = { interactionId: string; attemptId: string; state: "calling" | "ringing" | "connected" | "ended"; since: string;
  result: string | null; detail: string | null; to: string; endsAt: string | null;
  /** Absent from an older server. */
  maxMinutes?: number;
  /** For an admin, what to change and where when the call was not placed (`adminFix`). */
  fix?: string };

/** The agent is told five minutes before the call reaches its time limit. */
export const WARN_BEFORE_END_MS = 5 * 60_000;
export const limitWords = (minutes?: number) => !minutes ? "time" : minutes % 60 === 0 ? `${minutes / 60}-hour` : `${minutes}-minute`;
export const OUTBOUND_UNAVAILABLE = "This line can’t place outbound calls yet.";

const ADMISSION_WHY = RULE_WORDS;

export function refusalText(code: string | undefined, detail?: string, home?: string | null): string {
  if (code === "already_claimed") return `${detail || "Another agent"} is already returning this call.`;
  if (code === "withheld") return "The caller’s number was withheld, so there’s nothing to call back.";
  if (code === "item_done") return "This call has already been returned.";
  if (code === "source_mismatch") return "This item can’t be called back from here.";
  if (code === "not_found") return "This is no longer in Follow-ups: someone may have dealt with it.";
  if (code === "outbound_unsupported") return OUTBOUND_UNAVAILABLE;
  if (code === "outbound_off") return "Outgoing calls are switched off for this install, so nothing was called. Ask a manager: Settings → Calling rules says why.";
  if (code === "busy") return detail === "pending_offline" ? "You’re going offline after this, so no new calls." : "Finish your current call first.";
  if (code === "bounds") return (detail && ADMISSION_WHY[detail]) || ADMISSION_WHY.concurrency;
  if (code === "admission_refused") return `Not called: ${(detail && homeRuleWords(detail, home)) || "it isn’t allowed."}`;
  return knownRefusal(code) ?? "The call couldn’t be placed. Please try again.";
}

/** Never an internal code. */
function notPlacedText(detail: string | null): string {
  const fence = detail && /^origination_fence_refused:admission:([a-z_]+)/.exec(detail);
  if (fence) return `Not called: ${ADMISSION_WHY[fence[1]] ?? "it isn’t allowed."}`;
  const quota = detail && /^quota_exhausted:([a-z-]+)/.exec(detail);
  if (quota) return `Not called: ${quota[1] === "spend" ? ADMISSION_WHY.budget : ADMISSION_WHY.leg_slots}`;
  const blocked = blockedCountryOf(detail);
  if (blocked !== undefined) return `Not called: ${countryBlockedWords(blocked)}`;
  const provider = detail && /^provider_rejected:\S*\s*(.*)$/.exec(detail);
  if (provider) return provider[1].trim() ? `Not placed: ${provider[1].trim()}` : "Not placed: the phone network refused the call.";
  const why: Record<string, string> = {
    "agent-not-joined": "Your line didn’t connect in time, so the call wasn’t placed.",
    "agent-left": "Your line dropped before the call was placed.",
    "agent-hung-up": "You hung up before the call was placed.",
    "room-ended": "Your line dropped before the call was placed.",
    "outbound-off": "Outbound calls are switched off on this instance.",
  };
  return (detail && why[detail]) || "Not called: the call couldn’t be placed.";
}

export type DialLine = { id: string; label: string | null; number: string;
  /** The line's country (ISO 3166 alpha-2); absent from an older server. */
  country?: string | null };
export type DialPurpose = "reply" | "service" | "sales";
export type DialOptions = { lines: DialLine[]; defaultLineId?: string | null; purposes?: DialPurpose[];
  /** Absent from an older server. */
  homeCountry?: string;
  /** Agents can call any number, so the dial pad asks no reason for the call; absent from an older server (it asks). */
  anyNumber?: boolean };
export type DialBasis = { recentContact: boolean; knownCustomer: boolean; line?: AutoLine | null };
export type AutoLine = { id: string; label: string | null; number: string; reason: "chosen" | "local" | "cheapest" | "fallback" };
const RESULT_TEXT: Record<string, string> = { answered: "Call ended", busy: "Busy", "no-answer": "No answer", "invalid-number": "Number not in service",
  "network-failure": "Couldn’t place the call", failed: "Couldn’t place the call", "cancelled-by-us": "Call cancelled", "not-placed": "Not called",
  "not-connected": "Call ended before it was answered", "not-dialled": "Not called: the call couldn’t be placed.", "agent-lost": "Answered, but your line had dropped; the call was ended." };

export function endedText(call: Pick<OutboundCall, "result" | "detail">): string {
  if (call.result === "not-placed") return notPlacedText(call.detail);
  if (call.result === "answered" && call.detail === "answered-without-agent") return "Answered, but your line had dropped; the call was ended.";
  return RESULT_TEXT[call.result ?? ""] ?? "Call ended";
}

/** What the result card needs: the number, the line it went out on, how it ended (null while that is still being read). */
export type OutboundEnd = { interactionId: string; to: string; line: { label: string | null; number: string } | null;
  call: Pick<OutboundCall, "result" | "detail" | "fix"> | null; callBack: { kind: "voicemail" | "missed" | "callback" } | null };

export function ResultCard({ end }: { end: OutboundEnd }) {
  const { title } = resultWords(end);
  const Icon = end.call?.result === "not-placed" || end.call?.result === "not-dialled" ? PhoneOff : PhoneMissed;
  return <div className={styles.resultCard} data-result={end.call?.result ?? "pending"}><Icon aria-hidden /><div><b>{title}</b>
    <span>{[end.to, end.line ? `from ${end.line.label ?? end.line.number}` : null, end.callBack ? (end.callBack.kind === "callback" ? "scheduled callback" : `returning a ${end.callBack.kind === "voicemail" ? "voicemail" : "missed call"}`) : null]
      .filter(Boolean).join(" · ")}</span></div></div>;
}
export function ResultBody({ end, busy, onRetry, onDone }: { end: OutboundEnd; busy: boolean; onRetry: () => void; onDone: () => void }) {
  const { why } = resultWords(end);
  return <div className={styles.resultBody}>
    <p className={styles.resultWhy}>{why ?? (end.call ? "Nobody answered, so there is nothing to write up." : "Checking how the call ended…")}</p>
    {end.call?.fix && <p className={styles.fix} role="note" data-admin-fix><b>To change this:</b> <Linked text={end.call.fix} /></p>}
    <div className={styles.resultKeys}>
      <Button type="button" variant="primary" disabled={busy} onClick={onRetry} leading={<RotateCcw size={15} aria-hidden />}>Try again</Button>
      <Button type="button" disabled={busy} onClick={onDone}>Done</Button>
    </div>
  </div>;
}
function resultWords(end: OutboundEnd): { title: string; why: string | null } {
  const said = end.call ? endedText(end.call) : "Call ended";
  if (!said.startsWith("Not called: ")) return { title: said, why: null };
  const why = said.slice("Not called: ".length);
  return { title: "Not called", why: why.charAt(0).toUpperCase() + why.slice(1) };
}
