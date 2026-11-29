import { createHash } from "node:crypto";
import { and, desc, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import {
  EMAIL_OTP_POLICY,
  issueEmailOtp,
  verifyEmailOtp,
  type EmailOtpStore,
} from "@codefox/shared/auth/email-otp.ts";
import { appendEvent } from "@/lib/audit/log";
import type { DbOrTx } from "@/lib/db/client";
import { otpCodes } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

/**
 * Corsac's signer codes: the suite's emailed one-time code (`@codefox/shared/auth/email-otp.ts`, the §9 ruleset)
 * over Corsac's own `otp_codes` table, keyed by `subject` (a signing token, or `dl:<slug>:<email>`). Corsac keeps
 * its hash (SHA-256 of the code, so every code already issued still verifies), its evidence events, and the binding
 * of a verified code to the ceremony cookie.
 */

// Exported so email copy and route schemas derive from one source instead of
// re-stating "10 minutes" / "6 digits" in four files that can drift apart.
export const OTP_TTL_MS = EMAIL_OTP_POLICY.ttlMs;
export const OTP_CODE_LENGTH = EMAIL_OTP_POLICY.codeLength;
// A verified OTP proves mailbox control for one signing session, not for a day.
// Bound to the ceremony cookie (session_hash) as well, so a forwarded link in
// this window still cannot inherit the proof.
const VERIFIED_WINDOW_MS = EMAIL_OTP_POLICY.verifiedWindowMs;

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export class OtpLockedError extends Error {
  constructor(readonly lockedUntil: Date) {
    super(`OTP verification locked until ${lockedUntil.toISOString()}`);
    this.name = "OtpLockedError";
  }
}

/** Corsac's stored form: SHA-256 of the code alone (not bound to the row id), as every row already holds. */
const hashCode = (_id: string, code: string) => sha256Hex(code);

/** `otp_codes` for one subject. Superseding deletes the unconsumed rows; a consume records the ceremony cookie. */
function store(dbx: DbOrTx, subject: string, sessionToken?: string): EmailOtpStore {
  return {
    async lockedUntil(now) {
      const [row] = await dbx
        .select({ lockedUntil: otpCodes.lockedUntil })
        .from(otpCodes)
        .where(and(eq(otpCodes.subject, subject), gt(otpCodes.lockedUntil, now)))
        .orderBy(desc(otpCodes.lockedUntil))
        .limit(1);
      return row?.lockedUntil ?? null;
    },
    async newest() {
      const [row] = await dbx.select().from(otpCodes).where(eq(otpCodes.subject, subject)).orderBy(desc(otpCodes.createdAt)).limit(1);
      return row ? { ...row, issuedAt: row.createdAt } : null;
    },
    async supersede(_now, next) {
      const retired = await dbx
        .delete(otpCodes)
        .where(and(eq(otpCodes.subject, subject), isNull(otpCodes.consumedAt)))
        .returning({ attemptCount: otpCodes.attemptCount, expiresAt: otpCodes.expiresAt });
      const row = next(retired);
      await dbx.insert(otpCodes).values({ id: row.id, subject, codeHash: row.codeHash, attemptCount: row.attemptCount, expiresAt: row.expiresAt });
    },
    async recordFailure(id, { maxAttempts, lockAt }) {
      const [row] = await dbx
        .update(otpCodes)
        .set({
          attemptCount: sql`${otpCodes.attemptCount} + 1`,
          lockedUntil: sql`CASE WHEN ${otpCodes.attemptCount} + 1 >= ${maxAttempts} THEN ${lockAt.toISOString()}::timestamptz ELSE ${otpCodes.lockedUntil} END`,
        })
        .where(eq(otpCodes.id, id))
        .returning({ attemptCount: otpCodes.attemptCount, lockedUntil: otpCodes.lockedUntil });
      return row ?? null;
    },
    async consume(id, now) {
      const consumed = await dbx
        .update(otpCodes)
        .set({ consumedAt: now, sessionHash: sessionToken ? sha256Hex(sessionToken) : null })
        .where(and(eq(otpCodes.id, id), isNull(otpCodes.consumedAt), gt(otpCodes.expiresAt, now)))
        .returning({ id: otpCodes.id });
      return consumed.length > 0;
    },
  };
}

/** When the subject's lockout ends, or null while it is not locked out. */
export function otpLockedUntil(dbx: DbOrTx, subject: string): Promise<Date | null> {
  return store(dbx, subject).lockedUntil(new Date());
}

/**
 * Issue a 6-digit code for the subject: supersedes any prior unconsumed
 * codes, refuses while the subject is locked out. Superseding never resets
 * the failure budget — the new row inherits the live row's attempt count,
 * so a re-request never buys fresh attempts. Expired rows do NOT pass their
 * count on: their budget window (and any served lockout) is over, otherwise
 * a subject that ever locked would inherit a spent budget and could never
 * trigger the lockout threshold again.
 *
 * Appends `otp_requested` evidence only when documentId is given.
 */
export async function issueOtp(
  dbx: DbOrTx,
  { subject, documentId }: { subject: string; documentId?: string },
): Promise<{ code: string }> {
  const issued = await issueEmailOtp({ store: store(dbx, subject), policy: EMAIL_OTP_POLICY, newId: () => newId("otp"), hash: hashCode });
  if (!issued.ok) {
    // Corsac sets no window cap, so a refusal here is always the lockout.
    if (issued.reason === "locked") throw new OtpLockedError(issued.lockedUntil);
    throw new Error(`issueOtp: unexpected refusal ${issued.reason}`);
  }
  if (!issued.sent) throw new Error("issueOtp: unexpected cooldown"); // Corsac sets no cooldown
  if (documentId) await appendEvent(dbx, { documentId, type: "otp_requested", payload: { subject } });
  return { code: issued.code };
}

/**
 * Single-use verify. Success is one conditional UPDATE (unconsumed,
 * unexpired): a second verify of the same code is false and never touches
 * lockout state. A locked subject accepts nothing, correct code included. A
 * failure increments the live row's attempt count and, on the 5th, locks the
 * subject for 15 minutes in the same statement, appending ONE aggregated
 * `otp_failed` (no per-failure evidence).
 */
export async function verifyOtp(
  dbx: DbOrTx,
  {
    subject,
    code,
    documentId,
    sessionToken,
  }: { subject: string; code: string; documentId?: string; sessionToken?: string },
): Promise<boolean> {
  const checked = await verifyEmailOtp({ store: store(dbx, subject, sessionToken), policy: EMAIL_OTP_POLICY, entered: code, hash: hashCode });
  if (checked.ok) {
    if (documentId) await appendEvent(dbx, { documentId, type: "otp_verified", payload: { subject } });
    return true;
  }
  if (checked.reason === "locked" && checked.justLocked && documentId) {
    await appendEvent(dbx, { documentId, type: "otp_failed", payload: { subject, attempts: checked.attempts } });
  }
  return false;
}

/**
 * Ceremony-session check: this browser verified a code for the subject within
 * the window. A consumed row with a non-null session_hash (every standard
 * ceremony verify) requires the caller's ceremony cookie to match — a
 * forwarded link opens in a browser without the cookie and fails. Rows with a
 * null session_hash (direct-link, bound to the email address instead) match on
 * the subject alone. Consumption is only ever possible pre-expiry (the
 * conditional UPDATE enforces it), so a consumed row was unexpired when consumed.
 */
export async function isOtpVerified(
  dbx: DbOrTx,
  subject: string,
  sessionToken?: string,
): Promise<boolean> {
  const cutoff = new Date(Date.now() - VERIFIED_WINDOW_MS);
  const [row] = await dbx
    .select({ id: otpCodes.id, sessionHash: otpCodes.sessionHash })
    .from(otpCodes)
    .where(
      and(
        eq(otpCodes.subject, subject),
        isNotNull(otpCodes.consumedAt),
        gt(otpCodes.consumedAt, cutoff),
      ),
    )
    .orderBy(desc(otpCodes.consumedAt))
    .limit(1);
  if (!row) return false;
  if (row.sessionHash === null) return true; // direct-link / legacy: subject-bound
  return !!sessionToken && row.sessionHash === sha256Hex(sessionToken);
}
