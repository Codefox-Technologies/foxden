import { and, asc, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";

/**
 * The org's active members, reduced to what a people-picker needs.
 *
 * The People settings page runs the same `users` select inline, but behind
 * `requireAdminPageUser`. A share picker is used by any owner managing their own
 * document, not just admins — so the query lives here, un-admin-gated, and the
 * caller decides who may open the surface it feeds. Deactivated members are
 * dropped: you cannot meaningfully share with someone who cannot sign in. So
 * are agents (0033), which never sign in at all.
 */
export interface MemberOption {
  id: string;
  name: string | null;
  email: string;
}

export async function listActiveMembers(dbx: DbOrTx): Promise<MemberOption[]> {
  return dbx
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(and(isNull(users.deactivatedAt), eq(users.kind, "person")))
    .orderBy(asc(users.name), asc(users.email));
}

/**
 * The org's active admins, the people a member asks when a page or a default
 * is theirs to change: the settings no-access state and the Sharing page name
 * them. Same filter as `listActiveMembers`, narrowed to `role = 'admin'`.
 */
export async function listActiveAdmins(dbx: DbOrTx): Promise<MemberOption[]> {
  return dbx
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(and(isNull(users.deactivatedAt), eq(users.kind, "person"), eq(users.role, "admin")))
    .orderBy(asc(users.name), asc(users.email));
}
