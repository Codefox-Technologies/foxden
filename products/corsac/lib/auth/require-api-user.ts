// Session guard for dashboard-scoped API routes (the document byte routes).
// Mirrors require-page-user but returns a Response the caller hands back,
// instead of redirecting. Kept out of the lib/auth barrel: it transitively
// imports next/headers, which must not leak into non-Next test imports.
import { canViewWithGrants } from "@codefox/shared/access";
import type { User } from "@/lib/auth/bootstrap";
import { auth } from "@/lib/auth/kit";
import { ladderVisibility } from "@/lib/documents/visibility";
import { playgroundOn } from "@/lib/playground";

/**
 * The signed-in user for an API route, with the same access decision the page
 * guard applies (enforce mode denies a revoked user). Returns a 401
 * `{ code: "unauthorized" }` / 403 `{ code: "forbidden" }` Response, the
 * suite's API shape (`@codefox/shared/auth/product-auth`); the caller returns it as-is.
 */
export async function requireApiUser(): Promise<User | Response> {
  return auth.apiUser();
}

/**
 * May this user reach this document?
 *
 * **This used to be one line — "an admin reaches all" — and that line was the
 * entire sharing policy.** It was invisible (you had to read this function to
 * learn the rule) and unchoosable (an owner could not keep a document off the
 * admin's org-wide list). Migration 0015 turned it into a stored fact on the
 * suite ladder, and this function now asks `@codefox/shared/access` — the same
 * predicate Arctic's meetings use, so "private" means one thing in the suite
 * rather than two.
 *
 * What did NOT change: `admins` is the default for every existing document and
 * is exactly the old rule, so an admin sees today precisely what they saw
 * before. What is new is that an owner can move a document to `private`, and
 * then the admin cannot — deliberately, and without an override.
 *
 * Ownerless rows (there should be none in practice) stay reachable only through
 * the level arm, which for `admins` means admins and for `private` means
 * nobody. Callers return 404 on false, so another owner's document is never
 * confirmed to exist.
 *
 * Recipients are not consulted here and do not need to be: a counterparty
 * reaches their document through its signing token, a path this gate has never
 * stood in.
 *
 * **Shares (0018) are an OPTIONAL extra source, off by default.** A caller that
 * wants a shared person to reach a document passes the document's shared
 * addresses in `sharedEmails`; a match grants VIEW — dashboard read of the
 * document and its bytes, never signing. Callers that pass nothing (the
 * mutation guards in `actions.ts`, the builder's edit surface) behave exactly
 * as before, so a share is a reader and never a manager. The read surfaces
 * (the byte routes, the detail page) fetch `documentShareEmails` and pass them.
 */
export function canAccessDocument(
  user: User,
  doc: { ownerId: string | null; visibility?: string | null },
  opts: { sharedEmails?: readonly string[] } = {},
): boolean {
  // The playground reads every row as `private` and grants nothing by share
  // (`ladderVisibility`): a member reaches their own paper and nothing else.
  return canViewWithGrants(
    { visibility: ladderVisibility(doc), ownerId: doc.ownerId },
    { id: user.id, role: user.role, email: user.email },
    // No `link` here on purpose: this is the SESSION guard. A signed-in user
    // reaches a document by ladder or by share, never by presenting a link —
    // the public link surface is its own token-scoped route (`/l/[token]`),
    // where `isLinkLive` makes the same call the link arm would. `nowMs` is
    // only read when a link is present, so it is inert on this path.
    { sharedEmails: playgroundOn() ? undefined : opts.sharedEmails, nowMs: Date.now() },
    // Corsac's column is NOT NULL with a default, so there is no legacy era to
    // preserve here — unlike Arctic, whose pre-column rows are genuinely NULL.
    // The tighter fallback means a row that somehow holds an unknown value is
    // owner-only rather than org-wide.
    "private",
  );
}
