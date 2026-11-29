import { and, asc, eq, inArray } from "drizzle-orm";
import type { Visibility } from "@codefox/shared/access";
import type { DbOrTx } from "@/lib/db/client";
import { spaceMembers, users } from "@/lib/db/schema";
import { anothersPersonal, canEditPages, listSpaces, type SpaceView, type Viewer } from "./access";

/** Who can open a space, by name where its members are all who can: what moving a page into it shows them. */
export function audienceWords(visibility: Visibility, names: string[]): string {
  const listed = names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "nobody yet");
  if (visibility === "org") return "Everyone in the organisation can open it there.";
  if (visibility === "admins") return `Managers can open it there, and its members: ${listed}.`;
  return `Its members can open it there: ${listed}.`;
}

/**
 * Where a page in `fromSpaceId` may move (§8.1): every other space the person may add pages to, grouped by type in
 * the sidebar's order (`listSpaces`), their own space last. An agent's personal space its owner manages beside it is not
 * one of theirs (`anothersPersonal`), so it is not offered. A space for one party (a client) is another
 * party's (den gate G6), so it carries who can open a page there, which a move into it says first; any other space
 * carries null. The move screen and a space's bulk move read the same list.
 */
export async function moveTargets(db: DbOrTx, viewer: Viewer, fromSpaceId: string): Promise<Array<{ space: SpaceView; audience: string | null }>> {
  const targets = (await listSpaces(db, viewer))
    .filter((s) => s.id !== fromSpaceId && canEditPages(s) && !anothersPersonal(s, viewer))
    .sort((a, b) => Number(a.kind === "personal") - Number(b.kind === "personal"));
  const parties = targets.filter((s) => s.type?.forOneParty);
  const members = parties.length
    ? await db
        .select({ spaceId: spaceMembers.spaceId, name: users.name })
        .from(spaceMembers)
        .innerJoin(users, and(eq(users.organisationId, spaceMembers.organisationId), eq(users.id, spaceMembers.userId)))
        .where(and(eq(spaceMembers.organisationId, viewer.organisationId), inArray(spaceMembers.spaceId, parties.map((s) => s.id))))
        .orderBy(asc(users.name))
    : [];
  return targets.map((space) => ({
    space,
    audience: space.type?.forOneParty ? audienceWords(space.visibility, members.filter((m) => m.spaceId === space.id).map((m) => m.name)) : null,
  }));
}
