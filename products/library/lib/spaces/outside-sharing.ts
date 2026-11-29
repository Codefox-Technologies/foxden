import { and, asc, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { spaceMembers, users } from "@/lib/db/schema";

/**
 * "Allow outside sharing" is a door out (§8.4): with it on, the space's editors may send its pages to people
 * outside the organisation. Opening a door out is a person's act, so an agent may switch it off, never on
 * (`setAllowOutsideSharing`); the refusal names who can, the people managing the space.
 */

/** The people (never an agent) who manage the space and can act now, by name. */
export async function personManagersOf(db: DbOrTx, spaceId: string): Promise<string[]> {
  const rows = await db
    .select({ name: users.name })
    .from(spaceMembers)
    .innerJoin(users, and(eq(users.organisationId, spaceMembers.organisationId), eq(users.id, spaceMembers.userId)))
    .where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.spaceRight, "manage"), eq(users.kind, "person"), isNull(users.deactivatedAt)))
    .orderBy(asc(users.name));
  return rows.map((r) => r.name);
}

const listed = (names: string[]) => (names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`);

/** An agent asked to switch outside sharing on. `managers` are the people who can. */
export class OutsideSharingIsAPersonsError extends Error {
  constructor(readonly managers: string[]) {
    super(
      "An agent may switch outside sharing off, never on: letting a space's pages leave the organisation is a person's choice. " +
        (managers.length ? `Ask ${listed(managers)}, who ${managers.length === 1 ? "manages" : "manage"} this space, to switch it on in its settings.` : "Nobody can manage this space just now; a manager can add someone to manage it."),
    );
  }
}
