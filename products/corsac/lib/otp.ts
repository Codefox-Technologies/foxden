import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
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
 * The suite's emailed code over Corsac's `otp_codes`, keyed by `subject` (a signing token, or
 * `dl:<slug>:<email>`).
 */

// Email copy and route schemas derive from these; never restate "10 minutes" or "6 digits".
export const OTP_TTL_MS = EMAIL_OTP_POLICY.ttlMs;
export const OTP_CODE_LENGTH = EMAIL_OTP_POLICY.codeLength;
// Proves mailbox control for one signing session, not for a day. Also bound to the ceremony cookie
// (session_hash), so a forwarded link cannot inherit the proof.
const VERIFIED_WINDOW_MS = EMAIL_OTP_POLICY.verifiedWindowMs;

export class OtpLockedError extends Error {
  constructor(readonly lockedUntil: Date) {
    super(`OTP verification locked until ${lockedUntil.toISOString()}`);
    this.name = "OtpLockedError";
  }
}

/** SHA-256 of the code alone, as every stored row holds. */
const hashCode = (_id: string, code: string) => sha256Hex(code);

/** Superseding deletes the unconsumed rows; a consume records the ceremony cookie. */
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

/** Null while it is not locked out. */
export function otpLockedUntil(dbx: DbOrTx, subject: string): Promise<Date | null> {
  return store(dbx, subject).lockedUntil(new Date());
}

/**
 * Refuses while the subject is locked out. A new code inherits the live row's attempt count, so asking again
 * never buys fresh attempts. An expired row does not pass its count on: a subject that ever locked could
 * otherwise never reach the threshold again. Appends `otp_requested` only when documentId is given.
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
 * Success is one conditional UPDATE, so a second verify of the same code is false. A locked subject accepts
 * nothing, the correct code included. The 5th failure locks for 15 minutes in the same statement and appends
 * one `otp_failed`; single failures leave no evidence.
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
 * A row with a session_hash needs the caller's ceremony cookie to match, so a forwarded link fails. A row
 * without one (a direct link, bound to the email address) matches on the subject alone. A consumed row was
 * always unexpired when consumed.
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
  if (row.sessionHash === null) return true; // bound to the subject alone: a direct link, or an old row
  return !!sessionToken && row.sessionHash === sha256Hex(sessionToken);
}
