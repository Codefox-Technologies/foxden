import { sql } from "drizzle-orm";
import { registerWriteHook, type RecordChange } from "@/lib/core/records/hooks";
import type { RecordEventKind } from "@/lib/core/records/events";
import { loadTypeDefs } from "@/lib/core/defs";
import type { Id, ObjectTypeDef } from "@/lib/core/types";
import { oncePerSnapshot, one, type Tx } from "@/lib/db/tx";
import type { TriggerEvent, TriggerKind, TriggerT } from "../contract";
import { causalOf, dispatchEmission } from "./dispatch";
import { offerRecordEvent } from "./waits";

/**
 * Registered in lib/write-hooks.ts, so the web app and the worker both fire it. One emission per trigger
 * kind, with `sourceEventId = record_event:<id>` (stable across redelivery).
 */
const KINDS: Partial<Record<RecordEventKind, TriggerKind[]>> = {
  created: ["record.created", "record.field_matches"],
  updated: ["record.updated", "record.stage_changed", "record.field_matches"],
  stage_changed: ["record.updated", "record.stage_changed", "record.field_matches"],
  linked: ["record.updated", "record.field_matches"],
  unlinked: ["record.updated", "record.field_matches"],
  reparented: ["record.updated", "record.field_matches"],
  moved_board: ["record.updated", "record.field_matches"],
  time_logged: ["time.logged"],
};
const WATCHED: ReadonlySet<RecordEventKind> = new Set(["updated", "stage_changed", "linked", "unlinked", "reparented", "moved_board"]);

/** Cheap filters only; the dispatch job re-checks all of them. */
function prefilter(kind: TriggerKind, defs: ObjectTypeDef, change: RecordChange): (t: TriggerT) => boolean {
  const touched = new Set(change.touchedFieldIds);
  const keys = new Set(defs.fields.filter((f) => touched.has(f.id)).map((f) => f.key));
  const statusTouched = defs.fields.some((f) => f.type === "status" && touched.has(f.id));
  return (t) => {
    if (t.kind !== kind) return false;
    if (t.kind === "record.updated" && t.fields?.length) return t.fields.some((k) => keys.has(k));
    if (t.kind === "record.stage_changed") return t.field ? keys.has(t.field) : statusTouched;
    return true;
  };
}

function anyAutomation(tx: Tx, workspaceId: Id, boardId: Id): Promise<boolean> {
  return oncePerSnapshot(tx, anyAutomation, boardId, async () => !!(await one(tx, sql`
    SELECT 1 FROM automation_grant g JOIN automation a ON a.id = g.automation_id
    WHERE g.board_id = ${boardId} AND g.scope AND a.workspace_id = ${workspaceId} AND a.archived_at IS NULL LIMIT 1`)));
}

export async function automationWriteHook(tx: Tx, change: RecordChange): Promise<void> {
  const rec = change.record;
  if (WATCHED.has(change.kind)) await offerRecordEvent(tx, rec.id, change.eventId);
  const kinds = change.checklistItem ? KINDS[change.kind]?.filter((k) => k !== "record.created") : KINDS[change.kind];
  if (!kinds || !(await anyAutomation(tx, rec.workspaceId, rec.boardId))) return;
  const defs = await loadTypeDefs(tx, rec.objectTypeId);
  const sourceEventId = `record_event:${change.eventId}`;
  const causal = await causalOf(tx, change.cause, change.causeRef, sourceEventId);
  for (const kind of kinds) {
    const event: TriggerEvent = kind === "time.logged"
      ? { kind, workspaceId: rec.workspaceId, boardId: rec.boardId, recordId: rec.id, timeEntryId: (change.causeRef ?? "").replace(/^time_entry:/, ""), sourceEventId }
      : { kind: kind as "record.created", workspaceId: rec.workspaceId, boardId: rec.boardId, recordId: rec.id, recordEventId: change.eventId, sourceEventId };
    await dispatchEmission(tx, { event, causalRootId: causal.root, depth: causal.depth, actorKind: change.actor.principal.kind }, prefilter(kind, defs, change));
  }
  // A record a form created (`form:<view>`, or `form:<view>:public`) is a form submission too.
  const form = change.kind === "created" ? FORM_REF.exec(change.causeRef ?? "")?.[1] : undefined;
  if (form) {
    await dispatchEmission(tx, {
      event: { kind: "form.submitted", workspaceId: rec.workspaceId, boardId: rec.boardId, recordId: rec.id, formId: form, sourceEventId },
      causalRootId: causal.root, depth: causal.depth, actorKind: change.actor.principal.kind,
    });
  }
}
const FORM_REF = /^form:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?::public)?$/;

/**
 * A derived event carries no run of its own, so it CONTINUES the deepest chain that wrote this record or
 * one of the value's sources since its previous recalculation; else a loop through a formula restarts at
 * depth 0 on every hop, and the depth cap and cascade budget never apply.
 */
export async function emitDerived(tx: Tx, e: { workspaceId: Id; boardId: Id; recordId: Id; eventId: number; actorKind: "automation" }): Promise<void> {
  if (!(await anyAutomation(tx, e.workspaceId, e.boardId))) return;
  const sourceEventId = `record_event:${e.eventId}`;
  const cause = await derivedCause(tx, e.recordId, e.eventId);
  for (const kind of ["record.derived_changed", "record.field_matches"] as const) {
    await dispatchEmission(tx, {
      event: { kind, workspaceId: e.workspaceId, boardId: e.boardId, recordId: e.recordId, recordEventId: e.eventId, sourceEventId },
      causalRootId: cause?.root ?? sourceEventId, depth: cause ? cause.depth + 1 : 0, actorKind: e.actorKind,
    });
  }
}

/** The deepest run that wrote the record, or a source of its new values, since its last recalculation. */
async function derivedCause(tx: Tx, recordId: Id, eventId: number): Promise<{ root: string; depth: number } | null> {
  const r = await one<{ causal_root: string; depth: number }>(tx, sql`
    WITH src AS (
      SELECT ${recordId}::uuid AS id
      UNION
      SELECT sr.record_id FROM computed_event_source ces JOIN computed_source_record sr ON sr.set_id = ces.after_set
      WHERE ces.event_id = ${eventId}
    ), since AS (
      SELECT COALESCE(max(id), 0) AS id FROM record_event WHERE record_id = ${recordId} AND cause = 'derived' AND id < ${eventId}
    )
    SELECT ar.causal_root, ar.depth FROM record_event ev
    JOIN automation_run ar ON ar.id = substr(ev.cause_ref, 5)::uuid
    WHERE ev.record_id IN (SELECT id FROM src) AND ev.cause = 'automation' AND ev.cause_ref LIKE 'run:%'
      AND ev.id > (SELECT id FROM since) AND ev.id < ${eventId}
    ORDER BY ar.depth DESC LIMIT 1`);
  return r ? { root: r.causal_root, depth: r.depth } : null;
}

/** lib/write-hooks.ts calls it in every process that issues record commands. */
export function registerAutomationHooks(): void {
  const g = globalThis as unknown as { __sechuraAutomationHook?: () => void };
  g.__sechuraAutomationHook ??= registerWriteHook(automationWriteHook);
}
