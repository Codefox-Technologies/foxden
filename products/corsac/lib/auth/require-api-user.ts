// Kept out of the lib/auth barrel: it imports next/headers, which must not leak into non-Next test imports.
import { canViewWithGrants } from "@codefox/shared/access";
import type { User } from "@/lib/auth/bootstrap";
import { auth } from "@/lib/auth/kit";
import { ladderVisibility } from "@/lib/documents/visibility";
import { playgroundOn } from "@/lib/playground";

/**
 * The same access decision as the page guard (enforce mode denies a revoked user). A refusal is a 401 or 403
 * Response the caller returns as-is.
 */
export async function requireApiUser(): Promise<User | Response> {
  return auth.apiUser();
}

/**
 * The predicate is `@codefox/shared/access`'s, so "private" means one thing in the suite. A manager cannot
 * open a `private` document, deliberately and with no override. An ownerless row is reachable only through the
 * level arm: managers for `admins`, nobody for `private`.
 * Callers return 404 on false, so another owner's document is never confirmed to exist. A counterparty never
 * comes through here: they use their signing token.
 * Shares are off by default. A read surface passes the document's shared addresses in `sharedEmails`, and a
 * match grants view, never signing. Mutation guards must pass nothing, so a share is never a manager.
 */
export function canAccessDocument(
  user: User,
  doc: { ownerId: string | null; visibility?: string | null },
  opts: { sharedEmails?: readonly string[] } = {},
): boolean {
  // The playground reads every row as `private` and grants nothing by share (`ladderVisibility`).
  return canViewWithGrants(
    { visibility: ladderVisibility(doc), ownerId: doc.ownerId },
    { id: user.id, role: user.role, email: user.email },
    // No `link` here on purpose: a signed-in user reaches a document by ladder or by share, never by presenting a
    // link. That is the token-scoped `/l/[token]` (`isLinkLive`). `nowMs` is only read when a link is present.
    { sharedEmails: playgroundOn() ? undefined : opts.sharedEmails, nowMs: Date.now() },
    // A row that somehow holds an unknown value is owner-only, never org-wide.
    "private",
  );
}
