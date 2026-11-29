import { eq } from "drizzle-orm";
import { env } from "@/lib/config/env";
import { db, type DbOrTx } from "@/lib/db/client";
import { respondentSessions, type RespondentSession } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { hashToken, mintToken } from "@/lib/responses/tokens";

/**
 * Respondent sessions (§4/§9): minted only by a successful OTP verify,
 * random tokens (mintToken, NOT derivation — sessions are revocable state),
 * 24-h sliding expiry, revocable via revoked_at.
 */

/** Session TTL — RESPONDENT_SESSION_TTL_MS overrides; default 24 h. */
export function RESPONDENT_SESSION_TTL_MS(): number {
  return env().RESPONDENT_SESSION_TTL_MS ?? 86_400_000;
}

/**
 * Sliding renewal fires only once the stored expiry lags now + TTL by more
 * than this slack — so the 240/min upload-parts route extends a session at
 * most every 5 min instead of writing on every request.
 */
export const SLIDING_RENEW_SLACK_MS = 5 * 60_000;

/** Rights step-up (§9): how fresh a session must be to unlock edit/delete via a rights link. */
export const RIGHTS_STEPUP_MAX_AGE_MS = 15 * 60_000;

export async function createRespondentSession(
  tx: DbOrTx,
  recipient: { id: string; formId: string; email: string },
  now = new Date(),
): Promise<{ token: string; expiresAt: Date }> {
  const { token, hash } = mintToken();
  const expiresAt = new Date(now.getTime() + RESPONDENT_SESSION_TTL_MS());
  await tx.insert(respondentSessions).values({
    id: newId("rss"),
    tokenHash: hash,
    recipientId: recipient.id,
    formId: recipient.formId,
    verifiedEmail: recipient.email, // snapshotted at verify time — survives later recipient edits
    createdAt: now,
    expiresAt,
  });
  return { token, expiresAt };
}

/** `Authorization: Respondent <token>` — case-insensitive scheme, single space. */
export function parseRespondentAuth(req: Request): string | null {
  const header = req.headers.get("authorization");
  const m = header === null ? null : /^respondent (\S+)$/i.exec(header);
  return m ? m[1] : null;
}

export async function loadRespondentSession(token: string, now = new Date()): Promise<RespondentSession | null> {
  const [s] = await db
    .select()
    .from(respondentSessions)
    .where(eq(respondentSessions.tokenHash, hashToken(token)))
    .limit(1);
  if (!s || s.revokedAt !== null || s.expiresAt <= now) return null;
  const ttl = RESPONDENT_SESSION_TTL_MS();
  if (s.expiresAt.getTime() < now.getTime() + ttl - SLIDING_RENEW_SLACK_MS) {
    const expiresAt = new Date(now.getTime() + ttl);
    await db.update(respondentSessions).set({ expiresAt }).where(eq(respondentSessions.id, s.id));
    return { ...s, expiresAt };
  }
  return s;
}

/** The composition every respondent-authenticated route uses. */
export async function sessionForRequest(req: Request, now = new Date()): Promise<RespondentSession | null> {
  const token = parseRespondentAuth(req);
  return token === null ? null : loadRespondentSession(token, now);
}

/** Bookkeeping (§4): tie the session to the draft it created. */
export async function attachSessionResponse(dbx: DbOrTx, sessionId: string, responseId: string): Promise<void> {
  await dbx.update(respondentSessions).set({ responseId }).where(eq(respondentSessions.id, sessionId));
}
