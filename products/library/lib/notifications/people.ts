/**
 * Only an explicit `space_members` row gives more than reading, so this reads that table; active people
 * only, never an agent. notify() checks each one's right to the page again.
 */
import { spaceRightIncludes, type SpaceRight } from "@codefox/shared/access";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { spaceMembers, users } from "@/lib/db/schema";

export async function peopleWithRight(db: DbOrTx, organisationId: string, spaceId: string, needed: Exclude<SpaceRight, "read">): Promise<string[]> {
  const rows = await db
    .select({ id: users.id, right: spaceMembers.spaceRight })
    .from(spaceMembers)
    .innerJoin(users, and(eq(users.organisationId, spaceMembers.organisationId), eq(users.id, spaceMembers.userId)))
    .where(and(eq(spaceMembers.organisationId, organisationId), eq(spaceMembers.spaceId, spaceId), eq(users.kind, "person"), isNull(users.deactivatedAt)));
  return rows.filter((r) => spaceRightIncludes(r.right, needed)).map((r) => r.id);
}

/** Agents and the switched off are left out. */
export async function activePeople(db: DbOrTx, organisationId: string, ids: readonly string[]): Promise<Array<{ id: string; name: string }>> {
  if (!ids.length) return [];
  const rows = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.organisationId, organisationId), inArray(users.id, [...ids]), eq(users.kind, "person"), isNull(users.deactivatedAt)));
  return ids.map((id) => rows.find((r) => r.id === id)).filter((r): r is { id: string; name: string } => !!r);
}
