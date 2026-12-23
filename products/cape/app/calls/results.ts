import { MISSED_OUTCOMES } from "@/lib/reports/metrics";
import { unansweredOutbound } from "@/lib/outbound/outcomes";
import type { CallSummary } from "./types";

/** Must be the same rule as `lib/calls/query.ts` `resultSql`, which counts the list's figures. */
export type CallResult = "live" | "answered" | "missed" | "unanswered" | "open";
const missed = (outcome: string | null) => !!outcome && (MISSED_OUTCOMES as readonly string[]).includes(outcome);
export function callResult(call: Pick<CallSummary, "state" | "outcome">): CallResult {
  if (call.state === "live") return "live";
  if (!call.outcome) return "open";
  if (missed(call.outcome)) return "missed";
  if (unansweredOutbound(call.outcome)) return "unanswered";
  return "answered";
}

/** The values are the address's (`outcome=`), which Statistics links to. */
export const RESULT_OPTIONS = [
  { value: "answered", label: "Answered" },
  { value: "missed", label: "Missed" },
  { value: "voicemail", label: "Voicemail" },
  { value: "abandoned", label: "Hung up while waiting" },
  { value: "unanswered", label: "No answer (calls we made)" },
  { value: "none", label: "No outcome" },
] as const;
