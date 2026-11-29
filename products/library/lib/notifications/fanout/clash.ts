/**
 * A clash, told to the people whose unsaved edits clash, or the page's editors (design §6.6, §9):
 * the delivery lane hands this the write path's `library.clash.opened` and
 * `library.clash.unsaved` events (or `library.deliver.notice.clash`, with `what`), and this tells each person
 * through `notify()` (lib/notifications/notify.ts), which keeps §7.5 and each person's choices.
 *
 * - **Opened:** an outside write met unsaved live edits. The people who typed them (the live log's authors)
 *   are told, never the write's own authors. Once per incoming version.
 * - **Unsaved:** a save or a session's end was refused while the page is in clash, so the page's editors
 *   are told. Once per clash (the event's own key).
 */
import { and, eq } from "drizzle-orm";
import { docUpdates, pages, spaces, versions } from "@/lib/db/schema";
import type { DeliveryContext } from "@/lib/outbox/jobs";
import { notify } from "../notify";
import { peopleWithRight } from "../people";
import { CLASH_OPENED_BODY, CLASH_UNSAVED_BODY, clashOpenedTitle, clashUnsavedTitle } from "../words";

export async function fanOut(payload: Record<string, unknown>, { db, job }: DeliveryContext): Promise<void> {
  const organisationId = typeof payload.organisationId === "string" ? payload.organisationId : "";
  const pageId = typeof payload.pageId === "string" ? payload.pageId : "";
  const unsaved = job.kind === "library.clash.unsaved" || payload.what === "unsaved";
  const [page] = await db
    .select({ title: pages.title, spaceId: pages.spaceId, space: spaces.name, trashedAt: pages.trashedAt })
    .from(pages)
    .innerJoin(spaces, eq(spaces.id, pages.spaceId))
    .where(and(eq(pages.organisationId, organisationId), eq(pages.id, pageId)));
  if (!page || page.trashedAt) return;
  const common = { organisationId, href: `/p/${pageId}`, context: page.space, pageId };

  if (unsaved) {
    const version = Number(payload.version);
    const editors = await peopleWithRight(db, organisationId, page.spaceId, "edit");
    await notify(db, editors.map((userId) => ({ ...common, userId, kind: "clash.unsaved", title: clashUnsavedTitle(page.title), body: CLASH_UNSAVED_BODY, dedupeKey: `clash.unsaved:${pageId}:${Number.isInteger(version) ? version : "none"}` })));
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
      .map((userId) => ({ ...common, userId, kind: "clash.opened", title: clashOpenedTitle(page.title), body: CLASH_OPENED_BODY, dedupeKey: `clash.opened:${pageId}:${incoming}` })),
  );
}
