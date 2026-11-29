// The session guards for pages and actions. A layout is not an auth boundary in Next (a soft
// navigation can fetch a page without re-running its layout), so every page and every server action
// asks for its person itself.
import { notFound } from "next/navigation";
import { logAccessDecision } from "@codefox/shared/auth/grants.ts";
import { decideAccess } from "@/lib/access/feed";
import type { Viewer } from "@/lib/spaces/access";
import { currentUser } from "./cookies";
import { auth } from "./kit";
import type { User } from "./session";

/**
 * The signed-in person, or a redirect to /login (with `?next=`), or /setup before first boot; Codefox
 * Admin's answer on top of the local session, never in place of it (`enforce` sends them to
 * `/login?error=refused`). The guard is `@codefox/shared/auth/product-auth`'s `pageUser`.
 */
export async function requirePageUser(): Promise<User> {
  return auth.pageUser();
}

/** An organisation admin, or the page does not exist for them. */
export async function requireAdminPageUser(): Promise<User> {
  const user = await requirePageUser();
  if (user.role !== "admin") notFound();
  return user;
}

/** A server action's person, or a thrown refusal: an action is an endpoint, whatever page drew its form. */
export async function requireActionUser(): Promise<User> {
  const user = await currentUser();
  if (!user || !logAccessDecision(user.id, await decideAccess(user.id))) throw new Error("Your session has ended. Sign in again.");
  return user;
}

export function viewerOf(user: User): Viewer {
  return { id: user.id, organisationId: user.organisationId, role: user.role };
}

/** A route handler's person, or null: a route answers 401 itself rather than redirecting. */
export async function routeUser(): Promise<User | null> {
  const user = await currentUser();
  if (!user || !logAccessDecision(user.id, await decideAccess(user.id))) return null;
  return user;
}
