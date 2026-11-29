import { createHash } from "node:crypto";
import { hmacHex } from "@codefox/shared/contracts/hmac.ts";
import { safeEqual } from "@codefox/shared/crypto/purpose-keys.ts";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { appendEvent } from "@/lib/audit/log";
import { env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { otpCodes, recipientAccessCodes, recipients } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { OtpLockedError } from "@/lib/otp";
import { ACCESS_CODE_MAX_LENGTH, ACCESS_CODE_MIN_LENGTH } from "./access-code-rule";

export { ACCESS_CODE_MAX_LENGTH, ACCESS_CODE_MIN_LENGTH };

/**
 * Access code: a shared secret the sender gives the signer out of band (phone,
 * chat), so possession of the inbox alone does not open the document. SMS
 * delivery of a code is out of scope (it needs a provider); the sender
 * carries the code themselves.
 *
 * Only a keyed hash is stored (recipient_access_codes, 0029). Failed-attempt
 * counting, lockout and the browser-bound verified session reuse otp_codes
 * under the subject `ac:<signing token>`, so the OTP machinery's semantics
 * (5 failures, 15-minute lockout, ceremony-cookie binding) carry over.
 */

const LOCKOUT_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 5;

export const ACCESS_CODE_RULE = `The access code must be ${ACCESS_CODE_MIN_LENGTH} to ${ACCESS_CODE_MAX_LENGTH} characters`;

/** The otp_codes subject this recipient's attempts and verified session live under. */
export const accessCodeSubject = (signingToken: string): string => `ac:${signingToken}`;

/**
 * Surrounding whitespace is dropped (a code read down a phone line or pasted
 * from chat picks it up); the rest is compared exactly, case included.
 * Returns the normalised code, or a refusal message.
 */
export function parseAccessCode(raw: unknown): { ok: true; code: string } | { ok: false; error: string } {
  if (typeof raw !== "string") return { ok: false, error: ACCESS_CODE_RULE };
  const code = raw.trim();
  if (code.length < ACCESS_CODE_MIN_LENGTH || code.length > ACCESS_CODE_MAX_LENGTH)
    return { ok: false, error: ACCESS_CODE_RULE };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(code))
    return { ok: false, error: "The access code cannot contain control characters" };
  return { ok: true, code };
}

/**
 * hmac-sha256(APP_SECRET, "access-code" + recipient id + code), hex. The
 * purpose label and the recipient id keep a hash from being replayed against
 * another recipient or reused as any other digest the instance computes with
 * the same secret (saved-signature subjects, for one).
 */
export function hashAccessCode(recipientId: string, code: string): string {
  return hmacHex(env().APP_SECRET, `access-code\n${recipientId}\n${code}`);
}

function hashesEqual(a: string, b: string): boolean {
  return safeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

/** Store (or replace) a recipient's code and mark them 'email_link_code'. Callers own the guards. */
export async function storeAccessCode(
  dbx: DbOrTx,
  recipient: { id: string; signingToken: string | null },
  code: string,
): Promise<void> {
  const codeHash = hashAccessCode(recipient.id, code);
  await dbx
    .insert(recipientAccessCodes)
    .values({ recipientId: recipient.id, codeHash })
    .onConflictDoUpdate({
      target: recipientAccessCodes.recipientId,
      set: { codeHash, setAt: new Date() },
    });
  await dbx.update(recipients).set({ authMethod: "email_link_code" }).where(eq(recipients.id, recipient.id));
  // A new code starts from nothing: no inherited failures or lockout, and no
  // browser keeps the proof of the old one.
  if (recipient.signingToken)
    await dbx.delete(otpCodes).where(eq(otpCodes.subject, accessCodeSubject(recipient.signingToken)));
}

/**
 * Check a code for the ceremony's recipient. A locked recipient accepts
 * nothing, the right code included (throws OtpLockedError). Success inserts a
 * consumed otp_codes row bound to the browser's ceremony cookie, which
 * `isOtpVerified(subject)` then reads; the 5th failure locks for 15 minutes and
 * appends ONE `access_code_failed`. The code is never logged.
 */
export async function verifyAccessCode(
  dbx: DbOrTx,
  args: {
    recipient: { id: string; signingToken: string };
    documentId: string;
    code: string;
    sessionToken: string;
  },
): Promise<boolean> {
  const { recipient, documentId, code, sessionToken } = args;
  const subject = accessCodeSubject(recipient.signingToken);
  const now = new Date();
  const [lock] = await dbx
    .select({ lockedUntil: otpCodes.lockedUntil })
    .from(otpCodes)
    .where(and(eq(otpCodes.subject, subject), gt(otpCodes.lockedUntil, now)))
    .limit(1);
  if (lock?.lockedUntil) throw new OtpLockedError(lock.lockedUntil);

  const [stored] = await dbx
    .select({ codeHash: recipientAccessCodes.codeHash })
    .from(recipientAccessCodes)
    .where(eq(recipientAccessCodes.recipientId, recipient.id))
    .limit(1);
  const parsed = parseAccessCode(code);
  if (stored && parsed.ok && hashesEqual(stored.codeHash, hashAccessCode(recipient.id, parsed.code))) {
    await dbx.delete(otpCodes).where(and(eq(otpCodes.subject, subject), isNull(otpCodes.consumedAt)));
    await dbx.insert(otpCodes).values({
      id: newId("otp"),
      subject,
      codeHash: "access_code",
      consumedAt: now,
      sessionHash: createHash("sha256").update(sessionToken).digest("hex"),
      expiresAt: now,
    });
    await appendEvent(dbx, {
      documentId,
      type: "recipient_authenticated",
      payload: { recipientId: recipient.id, method: "access_code" },
    });
    return true;
  }

  // One live failure row per recipient, created on the first miss.
  const [live] = await dbx
    .select({ id: otpCodes.id })
    .from(otpCodes)
    .where(and(eq(otpCodes.subject, subject), isNull(otpCodes.consumedAt), gt(otpCodes.expiresAt, now)))
    .limit(1);
  let attempts: number;
  if (live) {
    const [row] = await dbx
      .update(otpCodes)
      .set({ attemptCount: sql`${otpCodes.attemptCount} + 1` })
      .where(eq(otpCodes.id, live.id))
      .returning({ attemptCount: otpCodes.attemptCount });
    attempts = row.attemptCount;
  } else {
    await dbx.insert(otpCodes).values({
      id: newId("otp"),
      subject,
      codeHash: "access_code_attempts",
      attemptCount: 1,
      expiresAt: new Date(now.getTime() + LOCKOUT_MS),
    });
    attempts = 1;
  }
  if (attempts >= MAX_ATTEMPTS) {
    await dbx
      .update(otpCodes)
      .set({ lockedUntil: new Date(now.getTime() + LOCKOUT_MS) })
      .where(and(eq(otpCodes.subject, subject), isNull(otpCodes.consumedAt)));
    await appendEvent(dbx, {
      documentId,
      type: "access_code_failed",
      payload: { recipientId: recipient.id, attempts },
    });
  }
  return false;
}
