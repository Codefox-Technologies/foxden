// A layout is not an auth boundary in Next.js: soft navigations and RSC requests can fetch a page's payload
// without re-running it. So every page under app/(dashboard)/ calls this first. Kept out of the lib/auth
// barrel: it imports next/headers, which must not leak into non-Next test imports.
import { forbidden, redirect } from "next/navigation";
import type { User } from "@/lib/auth/bootstrap";
import { auth } from "@/lib/auth/kit";

/** The login redirect carries the requested path as `?next=`, read from the header `proxy.ts` sets. */
export async function requirePageUser(): Promise<User> {
  return auth.pageUser();
}

/**
 * An action is an endpoint, and neither the page guard nor the layout runs before a POST reaches it, so it
 * asks for the same access decision as a page. An action that answers with data uses `requireApiUser` instead.
 */
export async function requireActionUser(): Promise<User> {
  return requirePageUser();
}

/**
 * Pages only: a server action uses `requireAdminActionUser`. `forbidden()` is the experimental
 * `authInterrupts` in next.config.ts.
 */
export async function requireAdminPageUser(): Promise<User> {
  const user = await requirePageUser();
  if (user.role !== "admin") forbidden();
  return user;
}

/** The settings actions' guard. Each action calls it itself, before it reads the form. */
export async function requireAdminActionUser(): Promise<User> {
  const user = await requirePageUser();
  if (user.role !== "admin") redirect("/documents");
  return user;
}
