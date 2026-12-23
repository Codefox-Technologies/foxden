/** A space's editors mark one for their space, an admin for the organisation. A mirrored page is never one: it is git's. */
import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { audit, pages, spaces, type TemplateScope } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { NotFoundError, readableSpace, requireSpaceRight, type Viewer } from "@/lib/spaces/access";

const TEMPLATE_SCOPES = ["space", "organisation"] as const satisfies readonly TemplateScope[];
const isTemplateScope = (v: unknown): v is TemplateScope => (TEMPLATE_SCOPES as readonly unknown[]).includes(v);

/** Whom a page is a template for, null for an ordinary page; null too for one the viewer cannot read. */
export async function templateScopeOf(db: DbOrTx, viewer: Viewer, pageId: string): Promise<TemplateScope | null> {
  const [row] = await db
    .select({ scope: pages.templateScope })
    .from(pages)
    .innerJoin(spaces, eq(spaces.id, pages.spaceId))
    .where(and(eq(pages.id, pageId), readableSpace(viewer)));
  return row?.scope ?? null;
}

export const MIRRORED_TEMPLATE = "A mirrored page cannot be a template: it is edited in git, and its space takes no new pages here.";
export const ORGANISATION_IS_ADMINS = "Only a manager makes a template for the whole organisation, or changes one.";

/** Making one for the organisation, or changing one that is, needs an admin as well as the edit right. */
export async function setTemplateScope(db: DbOrTx, viewer: Viewer, pageId: string, scope: TemplateScope | null): Promise<{ from: TemplateScope | null; to: TemplateScope | null }> {
  if (scope !== null && !isTemplateScope(scope)) throw new Error("A template is for its space or for the organisation.");
  return db.transaction(async (tx) => {
    const [page] = await tx
      .select({ spaceId: pages.spaceId, kind: spaces.kind, trashedAt: pages.trashedAt, scope: pages.templateScope })
      .from(pages)
      .innerJoin(spaces, eq(spaces.id, pages.spaceId))
      .where(and(eq(pages.id, pageId), readableSpace(viewer)))
      .for("update", { of: pages });
    if (!page) throw new NotFoundError();
    if (page.kind === "mirrored") throw new Error(MIRRORED_TEMPLATE);
    await requireSpaceRight(tx, viewer, page.spaceId, "edit");
    if (page.trashedAt) throw new Error("Restore the page before making it a template.");
    if ((scope === "organisation" || page.scope === "organisation") && scope !== page.scope && viewer.role !== "admin") throw new Error(ORGANISATION_IS_ADMINS);
    if (page.scope === scope) return { from: page.scope, to: scope };
    await tx.update(pages).set({ templateScope: scope }).where(eq(pages.id, pageId));
    await tx.insert(audit).values({ id: newId("aud"), organisationId: viewer.organisationId, actorId: viewer.id, action: "page.template", subjectKind: "page", subjectId: pageId, detail: { from: page.scope, to: scope } });
    return { from: page.scope, to: scope };
  });
}
