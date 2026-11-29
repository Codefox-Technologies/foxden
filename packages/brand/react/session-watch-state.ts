/** The least time between two checks: a tab flicked through is not a poll. */
export const SESSION_CHECK_GAP_MS = 3_000;

/** Whether a check is due: never while hidden, and not twice inside the gap. */
export function sessionCheckDue(now: number, last: number, hidden: boolean): boolean {
  return !hidden && now - last >= SESSION_CHECK_GAP_MS;
}

/** A same-origin path, nothing a response could use to send a person elsewhere. */
export function safeSignInPath(value: unknown): string | null {
  return typeof value === "string" && /^\/(?![/\\])/.test(value) ? value : null;
}
