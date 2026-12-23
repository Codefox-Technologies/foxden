import type { User } from "@/lib/auth/bootstrap";
import { auth } from "@/lib/auth/kit";

/**
 * Applies the same access decision the page guard does: a guard that stops at the pages leaves every route they call
 * wide open.
 */
export async function requireApiUser(): Promise<User | Response> {
  return auth.apiUser();
}
