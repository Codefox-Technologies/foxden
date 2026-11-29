// Kept out of lib/ceremony/http.ts: the auth kit imports next/headers, which
// must not leak into non-Next test imports.
import { requireApiUser } from "@/lib/auth/require-api-user";

/**
 * The address of the person signed in to Corsac in this browser, or undefined.
 *
 * A signing link needs no account and never asks for one. This only lets a
 * ceremony recognise a signer who happens to be signed in: their session
 * proves their mailbox as a verified code does (`mailboxProof`,
 * lib/ceremony/state.ts), so they can save a signature and be offered it on
 * the next document. The same guard as the dashboard's API routes, so an
 * account that is switched off or revoked proves nothing.
 */
export async function signedInEmail(): Promise<string | undefined> {
  const user = await requireApiUser();
  return user instanceof Response || user.kind !== "person" ? undefined : user.email;
}
