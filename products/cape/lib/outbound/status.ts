/**
 * Plan 03 §3.6: how an outbound customer leg ended, as the system knows it — the provider's final `CallStatus`
 * and `SipHangupCause`, and whether it was answered. Pure, with a table test; the agent never picks these (the
 * agent's own outcome is the wrap-up's).
 *
 *  - answered (the call-status `answered`, or a final status carrying `AnsweredTime`) → `answered`, whatever it
 *    ended with;
 *  - `busy` → busy; `no-answer` → no-answer (our ring `Timeout` ran out);
 *  - `failed` with SIP 404/410/484/604 → invalid-number; with a 5xx → network-failure; otherwise failed;
 *  - `canceled` → cancelled-by-us; an unanswered `completed` → cancelled-by-us where our own termination ended it
 *    (the agent hung up while it rang, or the ring clean-up), failed otherwise.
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
