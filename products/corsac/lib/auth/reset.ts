import { and, eq, gt, isNull } from "drizzle-orm";
import { AgentCannotSignInError } from "./agents";
import type { DbOrTx } from "@/lib/db/client";
import { passwordResetTokens, sessions, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { assertPasswordPolicy, hashPassword } from "@codefox/shared/auth/password.ts";
import { issueLinkToken, LINK_TTL_MS, linkTokenDigest } from "@codefox/shared/auth/link-token.ts";

/**
 * Returns the RAW token (the caller emails it); only its sha256 is stored.
 * Unknown email returns null without an obvious timing divergence — the
 * token is generated and hashed either way. An agent's address is null too,
 * in the same words (0033): an agent has no password to reset.
 */
export async function createPasswordReset(db: DbOrTx, email: string): Promise<string | null> {
  const link = issueLinkToken(LINK_TTL_MS.corsacPasswordReset); // 1h
  const [user] = await db.select({ id: users.id, kind: users.kind }).from(users).where(eq(users.email, email));
  if (!user || user.kind === "agent") return null;
  await db.insert(passwordResetTokens).values({
    id: newId("otp"),
    userId: user.id,
    tokenHash: link.digest,
    expiresAt: link.expiresAt,
  });
  return link.token;
}

/**
 * Single-use: one conditional UPDATE claims the token — no read-then-write.
 * The claim, the new hash and the revocation of every session the user holds
 * commit together: a reset is how an owner takes the account back, so a
 * browser an attacker already signed in (with the old password, a stolen
 * cookie) must lose its session the moment the password changes.
 */
export async function consumePasswordReset(
  db: DbOrTx,
  token: string,
  newPassword: string,
): Promise<boolean> {
  assertPasswordPolicy(newPassword); // before the claim — a rejected password never burns the token
  // Hashed outside the transaction so argon2's cost is never a held lock.
  const passwordHash = await hashPassword(newPassword);
  return db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(passwordResetTokens)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(passwordResetTokens.tokenHash, linkTokenDigest(token)),
          isNull(passwordResetTokens.usedAt),
          gt(passwordResetTokens.expiresAt, new Date()),
        ),
      )
      .returning({ userId: passwordResetTokens.userId });
    if (!claimed) return false;
    // Never a password for an agent (0033): refused, and the claim rolls back with it.
    const [person] = await tx
      .update(users)
      .set({ passwordHash })
      .where(and(eq(users.id, claimed.userId), eq(users.kind, "person")))
      .returning({ id: users.id });
    if (!person) throw new AgentCannotSignInError();
    await tx.delete(sessions).where(eq(sessions.userId, claimed.userId));
    return true;
  });
}
