// Kept out of lib/ceremony/http.ts: the auth kit imports next/headers, which must not leak into non-Next test
// imports.
import { requireApiUser } from "@/lib/auth/require-api-user";

/**
 * A signing link never needs an account. A signed-in session at the signer's address proves the mailbox as a
 * verified code does (`mailboxProof`). The same guard as the dashboard's API routes, so a switched-off or
 * revoked account proves nothing.
 */
export async function signedInEmail(): Promise<string | undefined> {
  const user = await requireApiUser();
  return user instanceof Response || user.kind !== "person" ? undefined : user.email;
}
