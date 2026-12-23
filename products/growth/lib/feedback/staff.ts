import { getSessionUser } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";

/**
 * An agreement is the customer's: with `signed_in` (a live Growth session) the page refuses to agree; `cookie` (a
 * session cookie that signs nobody in) is noted in its evidence. The cookie is read and never set here.
 */
export type StaffPresence = "signed_in" | "cookie" | null;

export async function staffPresence(dbx: DbOrTx, sessionCookie: string | null | undefined): Promise<StaffPresence> {
  if (!sessionCookie) return null;
  const user = await getSessionUser(dbx, sessionCookie).catch(() => null);
  return user ? "signed_in" : "cookie";
}

export function cookieFrom(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return decodeURIComponent(part.slice(at + 1).trim());
  }
  return null;
}
