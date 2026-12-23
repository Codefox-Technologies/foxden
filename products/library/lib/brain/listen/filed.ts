/**
 * What the door answers Arctic with: ids only, of pages that exist and are not in the trash. A page still
 * proposed is not named. A company's space comes first, since that is the one a reader of the call wants.
 * Naming a page grants nothing: Library decides who may open it when a person follows the link.
 */
import { LIBRARY_FILED_MAX, type LibraryFiledPage } from "@codefox/shared/contracts/library-arctic.ts";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { brainCallPages, pages } from "@/lib/db/schema";

export async function filedPages(db: DbOrTx, organisationId: string, meetingId: string): Promise<LibraryFiledPage[]> {
  return db
    .select({ pageId: pages.id, companyId: brainCallPages.companyId })
    .from(brainCallPages)
    .innerJoin(pages, and(eq(pages.id, brainCallPages.pageId), eq(pages.organisationId, brainCallPages.organisationId)))
    .where(and(eq(brainCallPages.organisationId, organisationId), eq(brainCallPages.meetingId, meetingId), isNull(pages.trashedAt)))
    .orderBy(sql`${brainCallPages.companyId} IS NULL`, brainCallPages.updatedAt, brainCallPages.spaceId)
    .limit(LIBRARY_FILED_MAX);
}

/**
 * The call's pages for a `meeting.enhanced`, none for one just refused and forgotten, `undefined` for a
 * deletion.
 */
export async function filedForPush(db: DbOrTx, body: unknown, outcome: string): Promise<LibraryFiledPage[] | undefined> {
  const e = body as { type?: unknown; orgId?: unknown; id?: unknown } | null;
  if (e?.type !== "meeting.enhanced" || typeof e.orgId !== "string" || typeof e.id !== "string") return undefined;
  return outcome === "forgotten" ? [] : filedPages(db, e.orgId, e.id);
}
