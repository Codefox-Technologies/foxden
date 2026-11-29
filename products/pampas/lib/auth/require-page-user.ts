// A layout is not an auth boundary in Next.js. Every page under (admin) must
// call this guard itself even though the shared layout also calls it for chrome.
import { redirect } from "next/navigation";
import type { User } from "@/lib/auth/bootstrap";
import { auth } from "@/lib/auth/kit";

/** The signed-in user, or a first-boot/sign-in redirect. The sign-in redirect
 *  carries `nextPath`, or else the path `proxy.ts` says was requested (the
 *  (admin) layout runs this guard before the page does, with no argument). A
 *  user Codefox Admin denies lands on `/login?error=refused`. The guard is
 *  `@codefox/shared/auth/product-auth`'s `pageUser`. */
export async function requirePageUser(nextPath?: string): Promise<User> {
  return auth.pageUser(nextPath);
}

/** The signed-in administrator, or a redirect to the forms home. */
export async function requireAdminPageUser(): Promise<User> {
  const user = await requirePageUser();
  if (user.role !== "admin") redirect("/forms");
  return user;
}
