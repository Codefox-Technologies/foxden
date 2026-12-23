import { sql } from "drizzle-orm";
import { emitSuiteEventVia } from "@codefox/shared/contracts/suite-events-emit.ts";
import { registerWriteHook, type RecordChange } from "@/lib/core/records/hooks";
import { loadTypeDefs } from "@/lib/core/defs";
import { rolesOf } from "@/lib/core/roles";
import type { Id, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import { suiteEventOutbox } from "@/lib/db/schema/suite-events";
import { one, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import { adminPeer } from "./subscribe";

/** Open to the workspace's people, not archived, and the install's own. */
export const TELLABLE = sql`b.visibility = 'org' AND b.archived_at IS NULL AND b.workspace_id = (SELECT id FROM workspace ORDER BY created_at LIMIT 1)`;

/**
 * One row in `suite_event_outbox`, in the caller's own transaction; nothing while Admin is not connected.
 * Ids only, and only about a board open to everyone at the company: whoever hears an event may not be on
 * another. `ref` makes the event's id, so the same thing told twice is one row.
 */
export async function tellSuite(tx: Tx, type: "sechura.item.done" | "sechura.item.late", item: { itemId: Id; boardId: Id }, ref: string): Promise<boolean> {
  if (!adminPeer()) return false;
  const told = await one<{ ok: boolean }>(tx, sql`
    SELECT ${TELLABLE} AS ok FROM board b WHERE b.id = ${item.boardId}`);
  if (!told?.ok) return false;
  return emitSuiteEventVia({
    enabled: () => true, newEventId: newId, orgId: null,
    insert: async (e) => (await tx.insert(suiteEventOutbox).values({ id: e.id, event: e }).onConflictDoNothing().returning({ id: suiteEventOutbox.id })).length > 0,
  }, { type, subject: item, data: {}, eventId: `sechura-${ref}` });
}

export function isDone(defs: ObjectTypeDef, row: RecordRow): boolean {
  const status = rolesOf(defs).status;
  return !!status && defs.stages.get(status.id)?.find((s) => s.key === row.values[status.key])?.category === "done";
}

/** One made or brought in already finished is not told. */
export async function tellDone(tx: Tx, change: RecordChange): Promise<void> {
  if (!change.before || !change.touchedFieldIds.length || change.cause === "import" || !adminPeer()) return;
  const defs = await loadTypeDefs(tx, change.record.objectTypeId);
  if (!change.touchedFieldIds.includes(rolesOf(defs).status?.id ?? "") || !isDone(defs, change.record) || isDone(defs, change.before)) return;
  await tellSuite(tx, "sechura.item.done", { itemId: change.record.id, boardId: change.record.boardId }, `done-${change.eventId}`);
}

const g = globalThis as unknown as { __sechuraSuiteEventHook?: () => void };
export function registerSuiteEventHook(): void {
  g.__sechuraSuiteEventHook ??= registerWriteHook(tellDone);
}
