/**
 * Deleting a space type that still holds spaces (Settings, Space types; 0043): an admin names another type, every
 * space moves there (`setSpaceType`), and then the type goes (`deleteSpaceType`). A space linked to a record keeps its
 * link only where the new type links the same kind of record; where it does not, the link ends first, said in the
 * confirm and audited, since the type its record made it for is going. Each step is the admin's own, checked again.
 */
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { audit, spaceLogos, spaces } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { deleteSpaceType, setSpaceType, SpaceTypeRefusal, spaceTypeBy } from "./types";

/** Moves every space of type `key` to `moveTo`, ending links the new type cannot hold, then deletes `key`. Answers how many moved and how many links ended. */
export async function moveSpacesAndDeleteType(db: DbOrTx, viewer: { id: string; organisationId: string; role: string }, key: string, moveTo: string): Promise<{ moved: number; unlinked: number }> {
  if (viewer.role !== "admin") throw new SpaceTypeRefusal("Only a manager deletes space types.");
  const from = await spaceTypeBy(db, viewer.organisationId, { key });
  if (!from) throw new SpaceTypeRefusal("There is no such space type here.");
  if (moveTo === key) throw new SpaceTypeRefusal("Choose another type to move its spaces to.");
  const to = await spaceTypeBy(db, viewer.organisationId, { key: moveTo });
  if (!to) throw new SpaceTypeRefusal(`There is no space type ${moveTo} here.`);
  const keepsLinks = !!from.link && !!to.link && from.link.app === to.link.app && from.link.recordType === to.link.recordType;
  // One transaction (the moves and the delete are savepoints in it), so a refusal part way leaves every space where it was.
  return db.transaction(async (tx) => {
    let unlinked = 0;
    if (!keepsLinks) {
      const linked = await tx
        .update(spaces)
        .set({ linkedRecordId: null })
        .where(and(eq(spaces.organisationId, viewer.organisationId), eq(spaces.typeId, from.id), isNotNull(spaces.linkedRecordId)))
        .returning({ id: spaces.id });
      unlinked = linked.length;
      for (const s of linked) {
        await tx.delete(spaceLogos).where(and(eq(spaceLogos.spaceId, s.id), eq(spaceLogos.source, "record")));
        await tx.insert(audit).values({ id: newId("aud"), organisationId: viewer.organisationId, actorId: viewer.id, action: "space.unlinked", subjectKind: "space", subjectId: s.id, detail: { from: from.key, to: to.key, why: "type deleted" } });
      }
    }
    // What is left of a space removed for good is not moved as a space: `deleteSpaceType` passes it on (0094).
    const held = await tx.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, viewer.organisationId), eq(spaces.typeId, from.id), isNull(spaces.removedAt)));
    for (const s of held) await setSpaceType(tx, viewer, s.id, moveTo);
    await deleteSpaceType(tx, viewer, key);
    return { moved: held.length, unlinked };
  });
}
