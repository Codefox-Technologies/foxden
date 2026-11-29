import type { User } from "@/lib/auth/bootstrap";
import { auth } from "@/lib/auth/kit";

/**
 * The signed-in user, or a response the API route returns as-is
 * (`{ code: "unauthorized" }` 401, `{ code: "forbidden" }` 403).
 *
 * Applies the same access decision the page guard does, so `enforce` mode
 * denies a revoked user at the API surface too: a guard that stops at the
 * pages leaves every route the pages call wide open.
 */
export async function requireApiUser(): Promise<User | Response> {
  return auth.apiUser();
}
