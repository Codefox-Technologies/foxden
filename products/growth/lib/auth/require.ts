// A layout is not an auth boundary in Next (a soft navigation can fetch a page without re-running its
// layout), so every page and every action asks for its person.
import { forbidden } from "next/navigation";
import { logAccessDecision } from "@codefox/shared/auth/grants.ts";
import { decideAccess } from "@/lib/access/feed";
import { HEAD } from "@/lib/brand/head";
import { currentUser } from "./cookies";
import { auth } from "./kit";
import type { User } from "./session";

/** The stored word is `admin`; a screen says "Can manage". */
export const canManage = (user: Pick<User, "role">): boolean => user.role === "admin";

export const MANAGE_REFUSAL = `Only a person who can manage ${HEAD.name} can change this.`;

/**
 * `/setup` before first boot, else `/login?next=` with the path `proxy.ts` recorded. Foxden Admin's
 * answer is layered on top of the local session (`enforce` sends a refused person to
 * `/login?error=refused`).
 */
export async function requirePageUser(): Promise<User> {
  return auth.pageUser();
}

export async function requireManagerPageUser(): Promise<User> {
  const user = await requirePageUser();
  if (!canManage(user)) forbidden();
  return user;
}

/** Said where the press was, never a redirect: what they typed stays on the page while they sign in. */
const SESSION_ENDED = "You have been signed out. Sign in from another tab, then try again here: what you typed is still on this page.";

/** Throws a refusal: an action is an endpoint, whatever page drew its form. */
export async function requireActionUser(): Promise<User> {
  const user = await currentUser();
  if (!user || !logAccessDecision(user.id, await decideAccess(user.id))) throw new Error(SESSION_ENDED);
  return user;
}

/**
 * The person, or the Response to answer with as it is (401 or 403); a 401 has words for an upload to
 * show.
 */
export async function requireApiUser(): Promise<User | Response> {
  const user = await auth.apiUser();
  return user instanceof Response && user.status === 401 ? Response.json({ code: "unauthorized", error: SESSION_ENDED }, { status: 401 }) : user;
}
