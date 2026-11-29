/**
 * A space's template setting (design §7.2, 0035): whether "New from template" in it
 * offers the organisation's templates beside its own. On for every space until its managers switch it
 * off, on its settings screen (and, in WS7, over MCP's `set_space_collaboration`).
 */
import { and, eq } from "drizzle-orm";
import { hasHumanManager, SPACE_MEMBERSHIP_COPY } from "@codefox/shared/access";
import type { DbOrTx } from "@/lib/db/client";
import { audit, spaces, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { requireSpaceRight, type Viewer } from "@/lib/spaces/access";
import { listMembers } from "@/lib/spaces/write";
import { templatesOfSpace, type TemplateListing } from "./list";

/** Whether the space offers the organisation's templates; null for no such space. The caller has decided the viewer reads it. */
export async function offersOrganisationTemplates(db: DbOrTx, spaceId: string): Promise<boolean | null> {
  const [row] = await db.select({ on: spaces.offerOrganisationTemplates }).from(spaces).where(eq(spaces.id, spaceId));
  return row ? row.on : null;
}

/**
 * What a space's settings show of its templates: whether it can hold any (a mirror makes no pages here),
 * its switch, and its own set. Null for no such space; the caller has decided the viewer reads it.
 */
export async function spaceTemplateSettings(db: DbOrTx, organisationId: string, spaceId: string): Promise<{ mirrored: boolean; offers: boolean; own: TemplateListing[] } | null> {
  const [row] = await db.select({ kind: spaces.kind, offers: spaces.offerOrganisationTemplates }).from(spaces).where(and(eq(spaces.organisationId, organisationId), eq(spaces.id, spaceId)));
  if (!row) return null;
  return { mirrored: row.kind === "mirrored", offers: row.offers, own: row.kind === "mirrored" ? [] : await templatesOfSpace(db, organisationId, spaceId) };
}

/**
 * Its managers switch it, under the space's row lock as every space setting is changed: never in a
 * personal space (its owner's alone, with nobody else's templates to want or not), an agent only while
 * a person manages beside it, and audited as `space.organisation_templates` with what it was. An
 * unchanged value writes nothing. Answers whether it changed.
 */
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
