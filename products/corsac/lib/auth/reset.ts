import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { AgentCannotSignInError } from "./agents";
import type { DbOrTx } from "@/lib/db/client";
import { passwordResetTokens, sessions, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { assertPasswordPolicy, hashPassword } from "@codefox/shared/auth/password.ts";
import { issueLinkToken, LINK_TTL_MS, linkTokenDigest } from "@codefox/shared/auth/link-token.ts";

/**
 * Returns the raw token (the caller emails it); only its sha256 is stored. An unknown email and an agent's
 * address answer null, and the token is generated and hashed either way so timing does not tell.
 */
export async function createPasswordReset(db: DbOrTx, email: string): Promise<string | null> {
  const link = issueLinkToken(LINK_TTL_MS.corsacPasswordReset); // 1h
  // Case-insensitive, as sign-in matches the address.
  const [user] = await db
    .select({ id: users.id, kind: users.kind })
    .from(users)
    .where(sql`lower(${users.email}) = lower(${email})`);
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
 * One conditional UPDATE claims the token, no read-then-write. The claim, the new hash and the revocation of
 * every session commit together: a browser an attacker already signed in must lose its session the moment the
 * password changes.
 */
export async function consumePasswordReset(
  db: DbOrTx,
  token: string,
  newPassword: string,
): Promise<boolean> {
  assertPasswordPolicy(newPassword); // before the claim: a rejected password never burns the token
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
    // Never a password for an agent: refused, and the claim rolls back with it.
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
