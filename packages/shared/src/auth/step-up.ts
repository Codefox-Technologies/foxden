/**
 * Step-up before a sensitive change: whether a product may go ahead without asking for a password now.
 *
 * One rule for every product, so a person signed in through Codefox Admin is never asked for a password they do not
 * have. A password can only be asked of an account that has one. A session made through Admin (the product stores
 * Admin's `sid` on it), or an account with no local password at all (made by a Codefox, Google or Microsoft sign-in),
 * has nothing a product could check: Admin owns that sign-in, and the session plus the level the caller already
 * required are the gate, as in every Codefox product (Cape dropped its own step-up for this reason, its migration
 * 0082). Everyone else re-confirms their password, stamped on the current session, within `maxAgeMs`.
 *
 * Dependency-free and pure: the product reads the session row and the account, and stamps `reauthAt` itself.
 */

/** How long a password re-confirmation lasts on a session: ten minutes of sensitive work. */
export const STEP_UP_MAX_AGE_MS = 10 * 60 * 1000;

export interface StepUpActor {
  userId: string;
  /** The CURRENT session row. `codefoxSid` is set on a session made by a sign-in through Codefox Admin. */
  session: { id: string; reauthAt: Date | null; codefoxSid?: string | null };
  /** False for an account with no local password. Absent reads as true, so a caller that cannot tell asks. */
  hasPassword?: boolean;
}

/** True while a password re-confirmation stamped at `reauthAt` is within `maxAgeMs`. */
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
