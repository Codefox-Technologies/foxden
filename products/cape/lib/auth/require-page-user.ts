// A layout is not an auth boundary in Next.js. Every page under (admin) must
// call this guard itself even though the shared layout also calls it for chrome.
import type { User } from "@/lib/auth/bootstrap";
import { auth } from "@/lib/auth/kit";

/**
 * The signed-in user, or a first-boot/sign-in redirect (`/login?next=`, built by
 * `loginPathWithReturn` from `nextPath` or the path `proxy.ts` recorded). Codefox
 * Admin's answer is layered on top of the local session, never in place of it; a
 * denied user lands on `/login?error=refused`, because bare it reads as a sign-in
 * that silently did nothing. The guard is `@codefox/shared/auth/product-auth`'s `pageUser`.
 */
export async function requirePageUser(nextPath?: string): Promise<User> {
  return auth.pageUser(nextPath);
}
