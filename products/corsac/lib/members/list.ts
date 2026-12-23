import { and, asc, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";

/**
 * Not behind an admin check: any owner uses the share picker, so the caller decides who may open the surface
 * it feeds. Deactivated members and agents are left out: neither can sign in.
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

/** The same filter, narrowed to `role = 'admin'`. */
export async function listActiveAdmins(dbx: DbOrTx): Promise<MemberOption[]> {
  return dbx
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(and(isNull(users.deactivatedAt), eq(users.kind, "person"), eq(users.role, "admin")))
    .orderBy(asc(users.name), asc(users.email));
}
