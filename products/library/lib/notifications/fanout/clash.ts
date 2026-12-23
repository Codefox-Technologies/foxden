/**
 * - Opened: an outside write met unsaved live edits. The people who typed them are told, never the write's
 * own authors, once per incoming version.
 * - Unsaved: a save or a session's end was refused while the page is in clash, so its editors are told,
 * once per clash.
 */
import { and, eq } from "drizzle-orm";
import { docUpdates, pages, versions } from "@/lib/db/schema";
import type { DeliveryContext } from "@/lib/outbox/jobs";
import { notify } from "../notify";
import { peopleWithRight } from "../people";
import { CLASH_OPENED_BODY, CLASH_UNSAVED_BODY, clashOpenedTitle, clashUnsavedTitle } from "../words";

export async function fanOut(payload: Record<string, unknown>, { db, job }: DeliveryContext): Promise<void> {
  const organisationId = typeof payload.organisationId === "string" ? payload.organisationId : "";
  const pageId = typeof payload.pageId === "string" ? payload.pageId : "";
  const unsaved = job.kind === "library.clash.unsaved" || payload.what === "unsaved";
  const [page] = await db
    .select({ title: pages.title, spaceId: pages.spaceId, trashedAt: pages.trashedAt })
    .from(pages)
    .where(and(eq(pages.organisationId, organisationId), eq(pages.id, pageId)));
  if (!page || page.trashedAt) return;
  const common = { organisationId, href: `/p/${pageId}`, pageId };

  if (unsaved) {
    const editors = await peopleWithRight(db, organisationId, page.spaceId, "edit");
    await notify(db, editors.map((userId) => ({ ...common, userId, kind: "clash.unsaved", title: clashUnsavedTitle(page.title), body: CLASH_UNSAVED_BODY })));
    return;
  }
  const incoming = Number(payload.incomingVersion);
  const [wrote] = await db.select({ authorIds: versions.authorIds }).from(versions).where(and(eq(versions.pageId, pageId), eq(versions.number, incoming)));
  const outside = new Set(wrote?.authorIds ?? []);
  const typed = await db.selectDistinct({ authorId: docUpdates.authorId }).from(docUpdates).where(eq(docUpdates.pageId, pageId));
  await notify(
    db,
    typed
      .map((t) => t.authorId)
      .filter((id) => !outside.has(id))
      .map((userId) => ({ ...common, userId, kind: "clash.opened", title: clashOpenedTitle(page.title), body: CLASH_OPENED_BODY })),
  );
}
