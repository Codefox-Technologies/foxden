import { sql } from "drizzle-orm";
import { loadTypeDefs } from "@/lib/core/defs";
import type { Id } from "@/lib/core/types";
import { rows, type Tx } from "@/lib/db/tx";
import { parseDateOffset, type TimeWatch } from "@/lib/core/recurrence/time-triggers";
import type { TriggerT } from "../contract";

/**
 * One watch per live automation with a time trigger, on its SCOPE boards, never boards it holds only as
 * write targets. The watch key carries the version, so a republished trigger starts afresh at now and
 * nothing in the past fires. Emissions name the automation, so only it is offered them.
 */
export async function automationTimeWatches(tx: Tx): Promise<TimeWatch[]> {
  const live = await rows<{ id: Id; workspace_id: Id; object_type_id: Id; version: number; trigger: TriggerT; boards: Id[] }>(tx, sql`
    SELECT a.id, a.workspace_id, a.object_type_id, a.current_version AS version, v.definition->'trigger' AS trigger,
           ARRAY(SELECT g.board_id FROM automation_grant g WHERE g.automation_id = a.id AND g.scope ORDER BY g.board_id) AS boards
    FROM automation a JOIN automation_version v ON v.automation_id = a.id AND v.version = a.current_version
    WHERE a.archived_at IS NULL AND a.trigger_kind IN ('date.reached', 'record.idle', 'schedule')
    ORDER BY a.id`);
  const out: TimeWatch[] = [];
  for (const a of live) {
    const key = `automation:${a.id}:v${a.version}`;
    const t = a.trigger;
    if (t.kind === "schedule") {
      out.push({ kind: "schedule", key, workspaceId: a.workspace_id, automationId: a.id, version: a.version, cron: t.cron });
      continue;
    }
    // No scope board: the trigger fires nowhere (an empty board list would mean "every board").
    if (!a.boards.length) continue;
    if (t.kind === "record.idle") {
      out.push({ kind: "record.idle", key, workspaceId: a.workspace_id, automationId: a.id, version: a.version, objectTypeId: a.object_type_id, boardIds: a.boards, idle: t.for });
    } else if (t.kind === "date.reached") {
      const defs = await loadTypeDefs(tx, a.object_type_id);
      const f = defs.fields.find((x) => x.key === t.field && !x.archivedAt);
      if (!f) continue;
      out.push({
        kind: "date.reached", key, workspaceId: a.workspace_id, automationId: a.id, version: a.version, objectTypeId: a.object_type_id, boardIds: a.boards,
        fieldId: f.id, offset: parseDateOffset(t.offset ?? "0"),
      });
    }
  }
  return out;
}
