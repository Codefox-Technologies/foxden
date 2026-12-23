import { eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { identities } from "@/db/schema";

/**
 * Read only by the setup link's window (`setup-link.ts`), which waits for a way that has been used, not only
 * configured. Written only when a sign-in has been decided, never on a refusal; a method's name and nothing
 * about the credential.
 */

export type SignInWay = "email" | "google" | "entra" | "foxden";

type SignInMethod = SignInWay | "setup_link";

export async function noteSignedIn(db: DbOrTx, identityId: string, method: SignInMethod): Promise<void> {
  await db.update(identities).set({ lastLoginMethod: method }).where(eq(identities.id, identityId));
}

/** With no ways, nobody's was. */
export async function someoneLastSignedInBy(db: DbOrTx, ways: readonly SignInWay[]): Promise<boolean> {
  if (ways.length === 0) return false;
  const [row] = await db
    .select({ id: identities.id })
    .from(identities)
    .where(inArray(identities.lastLoginMethod, [...ways]))
    .limit(1);
  return Boolean(row);
}
