import { eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { identities } from "@/db/schema";

/**
 * Which way each person last signed in (`identities.last_login_method`, 0051).
 *
 * One reader: the setup link's window (`setup-link.ts`), which stays open until
 * somebody has got in by a way that is set up. A way that is configured is not
 * yet a way that works (a mistyped mail key, a Google client with the wrong
 * redirect address), so the window asks what has been used, and this is the
 * record of it. It is written only when a sign-in has been decided, never on a
 * refusal, and it holds a method's name and nothing about the credential.
 */

/** A way to sign in that somebody sets up: a mailed link, Google, Microsoft. The names `sso_links.provider` uses. */
export type SignInWay = "email" | "google" | "entra";

/** Every door, the setup link included. */
export type SignInMethod = SignInWay | "setup_link";

/** Record the way this person just signed in. It replaces the one before. */
export async function noteSignedIn(db: DbOrTx, identityId: string, method: SignInMethod): Promise<void> {
  await db.update(identities).set({ lastLoginMethod: method }).where(eq(identities.id, identityId));
}

/** Whether anybody's most recent sign-in was by one of `ways`. With no ways, nobody's was. */
export async function someoneLastSignedInBy(db: DbOrTx, ways: readonly SignInWay[]): Promise<boolean> {
  if (ways.length === 0) return false;
  const [row] = await db
    .select({ id: identities.id })
    .from(identities)
    .where(inArray(identities.lastLoginMethod, [...ways]))
    .limit(1);
  return Boolean(row);
}
