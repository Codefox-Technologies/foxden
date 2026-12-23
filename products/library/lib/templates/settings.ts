import { eq } from "drizzle-orm";
import { hasHumanManager, SPACE_MEMBERSHIP_COPY } from "@codefox/shared/access";
import type { DbOrTx } from "@/lib/db/client";
import { audit, spaces, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { requireSpaceRight, type Viewer } from "@/lib/spaces/access";
import { listMembers } from "@/lib/spaces/write";

/** Whether the space offers the organisation's templates; null for no such space. The caller has decided the viewer reads it. */
export async function offersOrganisationTemplates(db: DbOrTx, spaceId: string): Promise<boolean | null> {
  const [row] = await db.select({ on: spaces.offerOrganisationTemplates }).from(spaces).where(eq(spaces.id, spaceId));
  return row ? row.on : null;
}

/** Never in a personal space, and an agent only while a person manages beside it. */
export async function setOfferOrganisationTemplates(db: DbOrTx, viewer: Viewer, spaceId: string, on: boolean): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, spaceId)).for("update");
    const space = await requireSpaceRight(tx, viewer, spaceId, "manage");
    if (space.kind === "personal") throw new Error("A personal space is its owner's alone.");
    const [actor] = await tx.select({ kind: users.kind }).from(users).where(eq(users.id, viewer.id));
    if (actor?.kind === "agent" && !hasHumanManager((await listMembers(tx, viewer, spaceId)) ?? [])) throw new Error(SPACE_MEMBERSHIP_COPY.noHumanManager);
    const [now] = await tx.select({ on: spaces.offerOrganisationTemplates }).from(spaces).where(eq(spaces.id, spaceId));
    if (now!.on === on) return false;
    await tx.update(spaces).set({ offerOrganisationTemplates: on }).where(eq(spaces.id, spaceId));
    await tx.insert(audit).values({ id: newId("aud"), organisationId: viewer.organisationId, actorId: viewer.id, action: "space.organisation_templates", subjectKind: "space", subjectId: spaceId, detail: { from: now!.on, to: on } });
    return true;
  });
}
