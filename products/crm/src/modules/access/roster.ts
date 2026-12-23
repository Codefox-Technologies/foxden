import type { Role } from "@codefox/shared/access";
import type { DbOrTx } from "@/db/client";
import { listMembers, type FennecMember } from "@/modules/auth/members";
import { grantedRoles } from "./feed";
import { membershipFromGrant } from "./people-from-admin";

// Do not add `server-only` here: plain Node runs this module, and that package throws there.

/**
 * `role` is the authority and the only thing any guard reads. `consoleRole` is Admin's word, for display
 * only: null when the console has no live grant for the person or is not connected. Nothing here writes.
 */
export interface RosterMember extends FennecMember {
  /** Display only, null when Admin has none. */
  consoleRole: string | null;
}

export async function teamRoster(db: DbOrTx): Promise<RosterMember[]> {
  // Fetched together, so a slow or unreachable console does not add its latency.
  const [members, granted] = await Promise.all([listMembers(db), grantedRoles()]);
  return members.map((m) => ({ ...m, consoleRole: granted.get(m.id) ?? null }));
}

/** Admin's `manager` is Fennec's member who sees the team, so it agrees with `member`. */
export function rolesDisagree(m: { role: Role; consoleRole: string | null }): boolean {
  if (m.consoleRole === null) return false;
  return (membershipFromGrant(m.consoleRole)?.role ?? m.consoleRole) !== m.role;
}
