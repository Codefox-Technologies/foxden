import { createHmac } from "node:crypto";
import { EMAIL_OTP_POLICY, issueEmailOtp, verifyEmailOtp, type EmailOtpPolicy, type EmailOtpStore } from "@codefox/shared/auth/email-otp.ts";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { env } from "@/lib/config/env";
import { db, type Tx } from "@/lib/db/client";
import { forms, otpChallenges, recipients } from "@/lib/db/schema";
import { renderOtpEmail, sendRespondentEmail } from "@/lib/email/respondent";
import { newId } from "@/lib/ids";
import { hashToken } from "@/lib/responses/tokens";
import { loadByRightsToken } from "@/lib/responses/rights";
import { createRespondentSession } from "./session";
import { orgName } from "@/lib/config/org";

/**
 * OTP challenges — the §9 ruleset, verbatim: 6 digits, 10-min TTL, 5
 * attempts then a 15-min lockout that blocks issuing AND verifying, one
 * active code per recipient, at most 6 codes per rolling 24 h, and a 60-s
 * reissue cooldown that returns the existing code's TTL without sending
 * a new email. Codes go ONLY to the recipient's stored email.
 *
 * The rules are the suite's (`@codefox/shared/auth/email-otp.ts`); Pampas adds
 * the cooldown and the day cap as options, and keeps its table, its keyed hash
 * and the session a verified code mints.
 */
export const OTP_TTL_MS = EMAIL_OTP_POLICY.ttlMs;
export const OTP_MAX_ATTEMPTS = EMAIL_OTP_POLICY.maxAttempts;
export const OTP_LOCKOUT_MS = EMAIL_OTP_POLICY.lockoutMs;
export const OTP_MAX_PER_DAY = 6;
export const OTP_REISSUE_COOLDOWN_MS = 60_000;

/** Pampas' policy: the suite's, with the cooldown and the day cap, and a new code starting at zero attempts (the cap is the bound). */
export const PAMPAS_OTP_POLICY: EmailOtpPolicy = {
  ...EMAIL_OTP_POLICY,
  inheritAttempts: false,
  reissueCooldownMs: OTP_REISSUE_COOLDOWN_MS,
  maxPerWindow: { count: OTP_MAX_PER_DAY, windowMs: 24 * 3_600_000 },
};

/**
 * HMAC(APP_SECRET, `otp:${challengeId}:${code}`) — keyed and id-bound, so a
 * DB leak alone can't brute the 10^6 code space offline.
 */
export function codeHashFor(challengeId: string, code: string): string {
  return createHmac("sha256", env().APP_SECRET).update(`otp:${challengeId}:${code}`).digest("hex");
}

/**
 * `otp_challenges` for one recipient. Superseding expires the live code in the
 * same transaction as the insert; `onConsumed` runs inside the consuming
 * transaction, so only the verify that wins the row mints a session.
 */
function challengeStore(recipientId: string, onConsumed?: (tx: Tx) => Promise<void>): EmailOtpStore {
  const newest = () =>
    db
      .select()
      .from(otpChallenges)
      .where(eq(otpChallenges.recipientId, recipientId))
      .orderBy(desc(otpChallenges.issuedAt))
      .limit(1)
      .then(([row]) => row ?? null);
  return {
    async lockedUntil() {
      return (await newest())?.lockedUntil ?? null;
    },
    newest,
    async countIssuedSince(since) {
      // COUNT is exact: rows are only swept past 24 h
      const [{ n }] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(otpChallenges)
        .where(and(eq(otpChallenges.recipientId, recipientId), gt(otpChallenges.issuedAt, since)));
      return n;
    },
    async supersede(now, next) {
      await db.transaction(async (tx) => {
        // one active code: the previous unconsumed code expires the instant a new one is issued
        await tx
          .update(otpChallenges)
          .set({ expiresAt: now })
          .where(and(eq(otpChallenges.recipientId, recipientId), isNull(otpChallenges.consumedAt), gt(otpChallenges.expiresAt, now)));
        const row = next([]);
        await tx.insert(otpChallenges).values({ id: row.id, recipientId, codeHash: row.codeHash, issuedAt: row.issuedAt, expiresAt: row.expiresAt });
      });
    },
    async recordFailure(id, { maxAttempts, lockAt }) {
      // atomic count + conditional lock: concurrent wrong guesses can't skip the lockout
      const [row] = await db
        .update(otpChallenges)
        .set({
          attemptCount: sql`${otpChallenges.attemptCount} + 1`,
          lockedUntil: sql`CASE WHEN ${otpChallenges.attemptCount} + 1 >= ${maxAttempts} THEN ${lockAt.toISOString()}::timestamptz ELSE ${otpChallenges.lockedUntil} END`,
        })
        .where(eq(otpChallenges.id, id))
        .returning({ attemptCount: otpChallenges.attemptCount, lockedUntil: otpChallenges.lockedUntil });
      return row ?? null;
    },
    async consume(id, now) {
      let won = false;
      await db.transaction(async (tx) => {
        // conditional consume: only the verify that wins the row mints a session;
        // a concurrent correct guess that lost the race answers otp_expired
        const consumed = await tx
          .update(otpChallenges)
          .set({ consumedAt: now })
          .where(and(eq(otpChallenges.id, id), isNull(otpChallenges.consumedAt)))
          .returning({ id: otpChallenges.id });
        if (consumed.length === 0) return;
        await onConsumed?.(tx);
        won = true;
      });
      return won;
    },
  };
}

export type RequestOtpResult =
  | { ok: true; expiresAt: Date; reissued: boolean }
  | { ok: false; code: "otp_locked" | "otp_limit" | "email_limited" | "mail_off"; retryAfterSeconds?: number };

export async function requestOtp(recipientId: string, now = new Date()): Promise<RequestOtpResult> {
  const [target] = await db
    .select({ email: recipients.email, formName: forms.name })
    .from(recipients)
    .innerJoin(forms, eq(forms.id, recipients.formId))
    .where(eq(recipients.id, recipientId))
    .limit(1);
  if (!target?.email) throw new Error("requestOtp: recipient not found"); // routes resolve first — only a torn race lands here

  const issued = await issueEmailOtp({ store: challengeStore(recipientId), policy: PAMPAS_OTP_POLICY, newId: () => newId("otp"), hash: codeHashFor, now });
  if (!issued.ok) {
    return issued.reason === "locked"
      ? { ok: false, code: "otp_locked", retryAfterSeconds: issued.retryAfterSeconds }
      : { ok: false, code: "otp_limit" };
  }
  // §9 cooldown: a re-request within 60 s returns the existing code's TTL — no email
  if (!issued.sent) return { ok: true, expiresAt: issued.expiresAt, reissued: false };

  // Outside the tx on purpose: a refused send keeps the challenge row — it
  // still counts toward the 6/24 h budget (§9), and the code is unusable
  // only in the sense that nobody received it.
  const rendered = renderOtpEmail({ formName: target.formName, orgName: orgName(), code: issued.code });
  const sent = await sendRespondentEmail({ to: target.email, emailType: "otp", ...rendered }, now);
  if (!sent.ok) return sent;
  return { ok: true, expiresAt: issued.expiresAt, reissued: true };
}

export type VerifyOtpResult =
  | { ok: true; session: string; expiresAt: Date }
  | { ok: false; code: "otp_locked" | "otp_expired" | "otp_incorrect"; attemptsRemaining?: number; retryAfterSeconds?: number };

export async function verifyOtp(recipientId: string, code: string, now = new Date()): Promise<VerifyOtpResult> {
  const [recipient] = await db
    .select({ id: recipients.id, formId: recipients.formId, email: recipients.email })
    .from(recipients)
    .where(eq(recipients.id, recipientId))
    .limit(1);

  let session: { token: string; expiresAt: Date } | undefined;
  const checked = await verifyEmailOtp({
    store: challengeStore(recipientId, async (tx) => {
      if (!recipient?.email) throw new Error("verifyOtp: recipient not found");
      session = await createRespondentSession(tx, { id: recipient.id, formId: recipient.formId, email: recipient.email }, now);
    }),
    policy: PAMPAS_OTP_POLICY,
    entered: code,
    hash: codeHashFor,
    now,
  });
  if (!checked.ok) {
    if (checked.reason === "locked") return { ok: false, code: "otp_locked", retryAfterSeconds: checked.retryAfterSeconds };
    if (checked.reason === "incorrect") return { ok: false, code: "otp_incorrect", attemptsRemaining: checked.attemptsRemaining };
    return { ok: false, code: "otp_expired" };
  }
  if (!session) return { ok: false, code: "otp_expired" };
  return { ok: true, session: session.token, expiresAt: session.expiresAt };
}

export type OtpTarget =
  | { ok: true; recipient: { id: string; email: string }; allowedOrigins: string[] }
  | { ok: false; code: "invalid_body" | "recipient_not_found" | "recipient_expired" | "recipient_withdrawn"; allowedOrigins: string[] };

/**
 * Resolve the /otp route body to a recipient. No-oracle (§9/§10): every
 * unknown, invalid or surface-less token answers a uniform 404
 * recipient_not_found — and no branch ever echoes an email address.
 */
export async function resolveOtpTarget(
  body: { recipientToken?: unknown; rightsToken?: unknown },
  now = new Date(),
): Promise<OtpTarget> {
  const hasRecipient = typeof body.recipientToken === "string" && body.recipientToken.length > 0;
  const hasRights = typeof body.rightsToken === "string" && body.rightsToken.length > 0;
  if (hasRecipient === hasRights) return { ok: false, code: "invalid_body", allowedOrigins: [] }; // exactly one token

  if (hasRecipient) {
    const [row] = await db
      .select({ recipient: recipients, allowedOrigins: forms.allowedOrigins })
      .from(recipients)
      .innerJoin(forms, eq(forms.id, recipients.formId))
      .where(eq(recipients.tokenHash, hashToken(body.recipientToken as string)))
      .limit(1);
    if (!row) return { ok: false, code: "recipient_not_found", allowedOrigins: [] };
    const { recipient, allowedOrigins } = row;
    if (recipient.deletedAt !== null) return { ok: false, code: "recipient_withdrawn", allowedOrigins };
    if (recipient.status === "expired" || (recipient.expiresAt !== null && recipient.expiresAt <= now)) {
      return { ok: false, code: "recipient_expired", allowedOrigins };
    }
    // a link recipient has no OTP surface at all — uniform 404
    if (recipient.authMode !== "otp" || recipient.email === null) {
      return { ok: false, code: "recipient_not_found", allowedOrigins };
    }
    return { ok: true, recipient: { id: recipient.id, email: recipient.email }, allowedOrigins };
  }

  // rights step-up: only responses that were verified AND belong to a recipient
  const d = await loadByRightsToken(body.rightsToken as string);
  if (!d || d.response.verifiedEmail === null || d.response.recipientId === null) {
    return { ok: false, code: "recipient_not_found", allowedOrigins: [] };
  }
  const [recipient] = await db
    .select({ id: recipients.id, email: recipients.email })
    .from(recipients)
    .where(eq(recipients.id, d.response.recipientId))
    .limit(1);
  if (!recipient?.email) return { ok: false, code: "recipient_not_found", allowedOrigins: d.form.allowedOrigins };
  return { ok: true, recipient: { id: recipient.id, email: recipient.email }, allowedOrigins: d.form.allowedOrigins };
}
