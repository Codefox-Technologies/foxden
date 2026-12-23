/**
 * Once answered it is `answered`, whatever it ended with. An unanswered `completed` is cancelled-by-us only where our
 * own termination ended it.
 */
export type OutboundResult = "answered" | "busy" | "no-answer" | "invalid-number" | "network-failure" | "failed" | "cancelled-by-us";

const INVALID = new Set([404, 410, 484, 604]);

export function outboundResult(f: { callStatus: string; sipCause: string | null; answered: boolean; endedByUs: boolean }): OutboundResult {
  if (f.answered) return "answered";
  const sip = f.sipCause && /^\d{3}$/.test(f.sipCause) ? Number(f.sipCause) : null;
  switch (f.callStatus) {
    case "busy": return "busy";
    case "no-answer": return "no-answer";
    case "canceled": return "cancelled-by-us";
    case "failed": return sip !== null && INVALID.has(sip) ? "invalid-number" : sip !== null && sip >= 500 && sip < 600 ? "network-failure" : "failed";
    default: return f.endedByUs ? "cancelled-by-us" : "failed";
  }
}
