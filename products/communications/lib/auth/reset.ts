import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { assertPasswordPolicy, hashPassword } from "@codefox/shared/auth/password.ts";
import { issueLinkToken, LINK_TTL_MS, linkTokenDigest } from "@codefox/shared/auth/link-token.ts";
import { composeEmail } from "@codefox/shared/email/compose";
import { LINK_FALLBACK, productEmailBrand } from "@codefox/shared/email/shell";
import type { Database } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { BYLINE } from "@/lib/email/reply-template";
import type { EmailMessage } from "@/lib/email/transport";

/**
 * "Forgot your password?" for a password account (migration 0037), Corsac's rule: only the link's sha256 is stored,
 * it works once and for an hour, and using it ends every session the account holds, so a browser signed in with the
 * old password loses its way in the moment the owner takes the account back.
 *
 * Only for an active person who already has a password. Someone who signs in through Codefox Admin has none here, and
 * a reset must not quietly give them a second way in that Admin never granted.
 */
export async function createPasswordReset(db: Database, email: string): Promise<string | null> {
  const link = issueLinkToken(LINK_TTL_MS.culpeoPasswordReset);
  const [user] = await db.execute(sql`
    select id from users where email = ${email.trim().toLowerCase()} and status = 'active' and kind = 'person' and password_hash is not null`);
  if (!user) return null;
  await db.execute(sql`
    insert into password_resets (id, user_id, token_digest, expires_at)
    values (${randomUUID()}, ${String(user.id)}::uuid, ${link.digest}, ${link.expiresAt.toISOString()}::timestamptz)`);
  return link.token;
}

/** Claims the link in one statement, sets the password and ends every session, all in one transaction. */
export async function consumePasswordReset(db: Database, token: string, password: string): Promise<void> {
  // Before the claim: a password the policy refuses never burns the link.
  try {
    assertPasswordPolicy(password);
  } catch (error) {
    throw new AppError("auth.weak_password", 400, error instanceof Error ? `${error.message}.` : "Choose a longer password.");
  }
  const passwordHash = await hashPassword(password);
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const [claimed] = await tx.execute(sql`
      update password_resets set used_at = now()
      where token_digest = ${linkTokenDigest(token)} and used_at is null and expires_at > now()
      returning user_id`);
    if (!claimed) throw new AppError("auth.reset_link_invalid", 400, "This link has expired or was already used. Ask for a new one.");
    const userId = String(claimed.user_id);
    const [person] = await tx.execute(sql`
      update users set password_hash = ${passwordHash}, updated_at = now()
      where id = ${userId}::uuid and status = 'active' and kind = 'person' returning id`);
    if (!person) throw new AppError("auth.reset_link_invalid", 400, "This link has expired or was already used. Ask for a new one.");
    await tx.execute(sql`update staff_sessions set revoked_at = now() where user_id = ${userId}::uuid and revoked_at is null`);
    await tx.execute(sql`
      insert into audit_events (id, actor_user_id, action) values (${randomUUID()}, ${userId}::uuid, 'password_reset')`);
  });
}

/** The reset email. Pure. */
export function renderPasswordResetEmail(input: { to: string; url: string; orgName: string }): EmailMessage {
  const mail = composeEmail({
    brand: productEmailBrand("communications", { name: input.orgName }),
    preheader: "A link to choose a new password, for the next hour.",
    title: "Choose a new password",
    body: [
      `Someone asked to reset the password for ${input.to} on ${input.orgName}'s Culpeo. The link works once, for the next hour, and signs you out everywhere once you use it.`,
      "If it was not you, ignore this email: your password stays as it is.",
    ],
    action: { url: input.url, label: "Choose a new password", fallbackLabel: LINK_FALLBACK },
    byline: BYLINE,
  });
  return { to: input.to, subject: "Reset your Culpeo password", ...mail };
}
