/**
 * One space per record and type in an organisation (`spaces_linked_record_idx`). A record another space
 * holds is refused, naming that space only when the admin can read it.
 */
import { violatedConstraint } from "@codefox/shared/http/action.ts";
import { and, eq, isNull, ne } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { audit, spaces, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { lockAccounts } from "@/lib/integrations/fennec/accounts";
import { readableSpace, type Viewer } from "./access";
import { linkedRecordChanged } from "./logo";
import { spaceTypeBy } from "./types";

/** Said to a person or an agent: why a link was not made. */
class SpaceLinkRefusal extends Error {}

const recordWord = (link: { app: string; recordType: string }) => `${link.app === "fennec" ? "Fennec" : link.app} ${link.recordType}`;

const MAX_RECORD_ID = 200;

export async function setSpaceRecord(db: DbOrTx, viewer: Viewer, spaceId: string, recordId: string | null): Promise<{ changed: boolean; linkedRecordId: string | null }> {
  return db.transaction(async (tx) => {
    await lockAccounts(tx, viewer.organisationId);
    const [me] = await tx.select({ role: users.role }).from(users).where(and(eq(users.id, viewer.id), eq(users.organisationId, viewer.organisationId), eq(users.kind, "person"), isNull(users.deactivatedAt)));
    if (me?.role !== "admin") throw new SpaceLinkRefusal("Only a manager links a space to a record.");
    const [space] = await tx
      .select({ id: spaces.id, kind: spaces.kind, typeId: spaces.typeId, linkedRecordId: spaces.linkedRecordId })
      .from(spaces)
      .where(and(eq(spaces.organisationId, viewer.organisationId), eq(spaces.id, spaceId)))
      .for("update");
    if (!space) throw new SpaceLinkRefusal("That space does not exist, or you cannot open it.");
    const next = recordId?.trim() || null;
    if (next === space.linkedRecordId) return { changed: false, linkedRecordId: next };
    const type = space.typeId ? await spaceTypeBy(tx, viewer.organisationId, { id: space.typeId }) : null;
    if (next && (space.kind === "personal" || !type)) throw new SpaceLinkRefusal("A personal space has no type, so it links to no record.");
    if (next && !type!.link) throw new SpaceLinkRefusal(`${type!.plural} link to no kind of record. A manager links the type to one in Settings, Space types (define_space_type's link), or moves the space to a type that links.`);
    if (next && next.length > MAX_RECORD_ID) throw new SpaceLinkRefusal(`A record's id is at most ${MAX_RECORD_ID} characters.`);

    const taken = async () => {
      const [holder] = await tx
        .select({ id: spaces.id })
        .from(spaces)
        .where(and(eq(spaces.organisationId, viewer.organisationId), eq(spaces.typeId, type!.id), eq(spaces.linkedRecordId, next!), ne(spaces.id, space.id)));
      if (!holder) return null;
      const [seen] = await tx.select({ name: spaces.name, slug: spaces.slug }).from(spaces).where(and(eq(spaces.id, holder.id), readableSpace(viewer)));
      return new SpaceLinkRefusal(
        seen
          ? `That ${recordWord(type!.link!)} already has a space in ${type!.plural}: ${seen.name} (${seen.slug}). Unlink it there first, or link this space to another record.`
          : `That ${recordWord(type!.link!)} already has a space in ${type!.plural}, one you cannot open. Its managers can unlink it.`,
      );
    };
    if (next) {
      const refusal = await taken();
      if (refusal) throw refusal;
    }
    try {
      await tx.transaction((sp) => sp.update(spaces).set({ linkedRecordId: next }).where(eq(spaces.id, space.id)));
    } catch (err) {
      // Another admin linked a space to it a moment ago.
      if (violatedConstraint(err) === "spaces_linked_record_idx" && next) throw (await taken()) ?? err;
      throw err;
    }
    await linkedRecordChanged(tx, viewer.organisationId, space.id);
    await tx.insert(audit).values({ id: newId("aud"), organisationId: viewer.organisationId, actorId: viewer.id, action: "space.linked", subjectKind: "space", subjectId: space.id, detail: { from: space.linkedRecordId, to: next } });
    return { changed: true, linkedRecordId: next };
  });
}
