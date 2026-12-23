import { sql } from "drizzle-orm";
import { parseMaterialRef } from "@codefox/shared/contracts/suite-graph.ts";
import type { Actor } from "@/lib/access/actor";
import { assertCanWrite, recordAccessView } from "@/lib/access/decision";
import { readableCard, type ReadableCard } from "@/lib/core/card/access";
import { DomainError, notFound } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, rows, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";

/**
 * A row is the page's ref and who linked it; what the page says is asked of Library each time, as the
 * person looking, and never kept here. Reading needs the record; changing needs the `link` write and a
 * record that is not archived. Any well-formed ref may be linked: a ref to a page someone may not read
 * shows them only that there is one.
 */

/** Each is asked of Library when the card opens. */
export const MAX_RECORD_PAGES = 12;

const staffOnly = (actor: Actor) => {
  if (actor.principal.kind === "client" || actor.principal.kind === "public") throw notFound();
};

function mayLink({ scope, defs, rec }: ReadableCard): boolean {
  try {
    const view = recordAccessView(defs, rec.row);
    assertCanWrite(scope, "link", view, view);
    return !rec.row.archivedAt;
  } catch {
    return false;
  }
}

/** Oldest first. */
export async function listRecordPages(tx: Tx, actor: Actor, recordId: Id): Promise<{ refs: string[]; canEdit: boolean }> {
  staffOnly(actor);
  const card = await readableCard(tx, actor, recordId);
  const found = await rows<{ page_ref: string }>(tx, sql`
    SELECT page_ref FROM record_page WHERE record_id = ${card.rec.row.id} AND workspace_id = ${actor.principal.workspaceId} ORDER BY created_at, id`);
  return { refs: found.map((r) => r.page_ref), canEdit: mayLink(card) };
}

/** Else `not_found`, `forbidden` or `validation`. */
async function linkable(tx: Tx, actor: Actor, recordId: Id, ref: unknown): Promise<{ recordId: Id; ref: string }> {
  staffOnly(actor);
  const card = await readableCard(tx, actor, recordId);
  const view = recordAccessView(card.defs, card.rec.row);
  assertCanWrite(card.scope, "link", view, view);
  if (card.rec.row.archivedAt) throw new DomainError("validation", "This record is archived. Restore it first.");
  if (typeof ref !== "string" || !parseMaterialRef("library", ref)) throw new DomainError("validation", "Choose a page.", { field: "ref" });
  return { recordId: card.rec.row.id, ref };
}

/** Linking one that is already there changes nothing. */
export async function addRecordPage(tx: Tx, actor: Actor, input: { recordId: Id; ref: unknown }): Promise<void> {
  const { recordId, ref } = await linkable(tx, actor, input.recordId, input.ref);
  const added = await rows<{ id: string }>(tx, sql`
    INSERT INTO record_page (id, workspace_id, record_id, page_ref, added_by)
    SELECT ${newId()}, ${actor.principal.workspaceId}, ${recordId}, ${ref}, ${actor.principal.id}
    WHERE (SELECT count(*) FROM record_page WHERE record_id = ${recordId}) < ${MAX_RECORD_PAGES}
    ON CONFLICT ON CONSTRAINT record_page_once DO NOTHING
    RETURNING id`);
  if (added.length) return;
  const there = await one<{ id: string }>(tx, sql`SELECT id FROM record_page WHERE record_id = ${recordId} AND page_ref = ${ref}`);
  if (!there) throw new DomainError("validation", `A record holds up to ${MAX_RECORD_PAGES} pages. Remove one first.`);
}

/** Unlinking one that is not there changes nothing. */
export async function removeRecordPage(tx: Tx, actor: Actor, input: { recordId: Id; ref: unknown }): Promise<void> {
  const { recordId, ref } = await linkable(tx, actor, input.recordId, input.ref);
  await tx.execute(sql`DELETE FROM record_page WHERE record_id = ${recordId} AND page_ref = ${ref}`);
}
