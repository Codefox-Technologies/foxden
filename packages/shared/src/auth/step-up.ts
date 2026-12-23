/**
 * Whether a sensitive change may go ahead without asking for a password now. A password is asked only of an
 * account that has one: for a session made through Admin (`codefoxSid`), or an account with no local password, the
 * session and its level are the gate.
 * Pure: the product reads the rows and stamps `reauthAt`.
 */

/** How long a password re-confirmation lasts on a session. */
export const STEP_UP_MAX_AGE_MS = 10 * 60 * 1000;

export interface StepUpActor {
  userId: string;
  /** The CURRENT session row. `codefoxSid` is set on a session made by a sign-in through Codefox Admin. */
  session: { id: string; reauthAt: Date | null; codefoxSid?: string | null };
  /** False for an account with no local password. Absent reads as true, so a caller that cannot tell asks. */
  hasPassword?: boolean;
}

export function stepUpFresh(reauthAt: Date | null, now = new Date(), maxAgeMs = STEP_UP_MAX_AGE_MS): boolean {
  if (!reauthAt) return false;
  return now.getTime() - reauthAt.getTime() < maxAgeMs;
}

/** Whether `actor` may make a sensitive change now, or must first confirm their password (`reauth_required`). */
export function stepUpSatisfied(actor: StepUpActor, now = new Date(), maxAgeMs = STEP_UP_MAX_AGE_MS): boolean {
  if (actor.session.codefoxSid) return true;
  if (actor.hasPassword === false) return true;
  return stepUpFresh(actor.session.reauthAt, now, maxAgeMs);
}
