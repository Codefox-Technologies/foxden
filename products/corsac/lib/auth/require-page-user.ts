// Session guard for dashboard pages. The (dashboard) layout renders the same
// check, but a layout is NOT an auth boundary in Next.js — soft navigations
// and segment-level RSC requests can fetch a page's payload without
// re-running its layout — so every page under app/(dashboard)/ calls this
// first. Kept out of the lib/auth barrel: it transitively imports
// next/headers, which must not leak into non-Next test imports.
import { forbidden, redirect } from "next/navigation";
import type { User } from "@/lib/auth/bootstrap";
import { auth } from "@/lib/auth/kit";

/**
 * The signed-in user, or a redirect to /login (or /setup on first boot). The
 * login redirect carries the requested path as `?next=` (read from the header
 * `proxy.ts` sets), so a deep link from another product survives sign-in. A
 * user Codefox Admin denies lands on `/login?error=refused`. The guard is
 * `@codefox/shared/auth/product-auth`'s `pageUser`.
 */
export async function requirePageUser(): Promise<User> {
  return auth.pageUser();
}

/**
 * A server action's person, or a redirect: an action is an endpoint, and neither the page guard nor the layout
 * stands between a POST and the handler, so it asks for the same access decision a page does (a person Admin
 * revoked is sent to `/login?error=refused`, not let through on an old cookie). The redirect is the answer an
 * action here has always given a signed-out caller. An action that answers with data instead of redirecting uses
 * `requireApiUser` and reads a `Response` as "refused".
 */
export async function requireActionUser(): Promise<User> {
  return requirePageUser();
}

/**
 * The signed-in admin, or the settings no-access state for a member: Next's
 * `forbidden()` (experimental `authInterrupts`, next.config.ts) renders
 * `app/(dashboard)/settings/forbidden.tsx` inside the shell with a 403, so a
 * member who follows a link to an admin page is told it is for admins and who
 * they are, instead of landing on /documents with no word of why.
 *
 * Pages only. A server action uses `requireAdminActionUser` below: an action is
 * an endpoint, and neither this guard nor the layout stands between a POST and
 * the handler.
 */
export async function requireAdminPageUser(): Promise<User> {
  const user = await requirePageUser();
  if (user.role !== "admin") forbidden();
  return user;
}

/**
 * The signed-in admin, or a redirect to /documents: the settings actions'
 * guard, refusing a member exactly as it always has. Each action calls it
 * itself, before it reads the form.
 */
export async function requireAdminActionUser(): Promise<User> {
  const user = await requirePageUser();
  if (user.role !== "admin") redirect("/documents");
  return user;
}
