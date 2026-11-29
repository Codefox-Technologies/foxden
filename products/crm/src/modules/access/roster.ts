import type { Role } from "@codefox/shared/access";
import type { DbOrTx } from "@/db/client";
import { listMembers, type FennecMember } from "@/modules/auth/members";
import { grantedRoles } from "./feed";
import { membershipFromGrant } from "./people-from-admin";

// This module is shared by Next.js server components and the standalone MCP
// process. Do not add the Next.js-only `server-only` marker here: plain
// Node/tsx executes that package and throws before the MCP can start.

/**
 * The team roster, with what Codefox Admin says about each person beside what
 * Fennec says.
 *
 * Two systems hold a role for the same human and neither one tells the other.
 * That is deliberate — "the feed decides whether you are *in*; the product
 * decides what you can *do*", and no product in the suite lets the console
 * write its `users.role`. The cost of that decoupling is that a divergence is
 * invisible: an admin grants somebody `fennec:admin` in the console, nothing
 * happens in Fennec, and there is no screen anywhere that shows why.
 *
 * This is that screen's data. `role` is the authority and the only thing any
 * guard reads; `consoleRole` is a second opinion to render, and it is null both
 * when the console has no live grant for that person and when the integration
 * is not wired at all.
 *
 * Fixing a divergence stays a deliberate act on Fennec's own People page, where
 * the last-admin rule and the audit event live. Nothing here writes. The one
 * exception is PEOPLE_MANAGED_BY=admin, where Admin is the master and its
 * grants are folded in through those same services (`./people-from-admin.ts`).
 */
export interface RosterMember extends FennecMember {
  /** Codefox Admin's word, or null when it has none. Display only. */
  consoleRole: string | null;
}

export async function teamRoster(db: DbOrTx): Promise<RosterMember[]> {
  // The roster is the shape of the answer; the console is an annotation on it.
  // Fetched together rather than in sequence — a slow or unreachable console
  // must not add its latency to a page that works without it.
  const [members, granted] = await Promise.all([listMembers(db), grantedRoles()]);
  return members.map((m) => ({ ...m, consoleRole: granted.get(m.id) ?? null }));
}

/** Somebody the two systems disagree about. The only case worth rendering.
 *  Admin's `manager` is Fennec's member (who sees the team), so it agrees with `member`. */
export function rolesDisagree(m: { role: Role; consoleRole: string | null }): boolean {
  if (m.consoleRole === null) return false;
  return (membershipFromGrant(m.consoleRole)?.role ?? m.consoleRole) !== m.role;
}
