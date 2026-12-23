import { sql } from "drizzle-orm";
import { ident } from "@/lib/core/ddl/manager";
import { loadTypeDefs } from "@/lib/core/defs";
import { addDays, dueExpr } from "@/lib/core/mywork/my-work";
import { todayIn } from "@/lib/core/query/list";
import { rolesOf } from "@/lib/core/roles";
import type { Id } from "@/lib/core/types";
import { one, rows, withCommandTx } from "@/lib/db/tx";
import { TELLABLE, tellSuite } from "./emit";
import { adminPeer } from "./subscribe";

/**
 * Told once for each due day, in the workspace's timezone. Looked for hourly among what was due in the
 * last five days: enough for a worker down over a long weekend, and a server first connected to Admin does
 * not tell it about every old item.
 */
export const LATE_EVERY_MS = 60 * 60_000;
const LOOK_BACK_DAYS = 5;
/**
 * Per transaction, so a board brought in with a thousand old dates never holds others up; the rest in the
 * next.
 */
const BATCH = 200;

export async function sweepLateItems(now = new Date()): Promise<number> {
  if (!adminPeer()) return 0;
  const { types, tz } = await withCommandTx(async (tx) => {
    const ws = await one<{ id: Id; timezone: string }>(tx, sql`SELECT id, timezone FROM workspace ORDER BY created_at LIMIT 1`);
    return { tz: ws?.timezone ?? "Europe/London", types: ws ? await rows<{ id: Id }>(tx, sql`SELECT id FROM object_type WHERE workspace_id = ${ws.id} AND archived_at IS NULL ORDER BY id`) : [] };
  });
  const today = todayIn(tz, now);
  let told = 0;
  for (const t of types) for (let n = BATCH; n === BATCH; told += n) n = await withCommandTx(async (tx) => {
    const defs = await loadTypeDefs(tx, t.id);
    const { field: due, status } = rolesOf(defs).deadline;
    if (!due || !status) return 0;
    const closed = (defs.stages.get(status.id) ?? []).filter((s) => s.category === "done" || s.category === "cancelled").map((s) => s.id);
    const day = dueExpr(due, tz);
    const late = await rows<{ id: Id; board_id: Id; due: string }>(tx, sql`
      SELECT r.id, r.board_id, ${day} AS due FROM ${ident(defs.tableName)} r
      JOIN board b ON b.id = r.board_id AND ${TELLABLE}
      WHERE r.archived_at IS NULL AND ${day} < ${today} AND ${day} >= ${addDays(today, -LOOK_BACK_DAYS)}
        AND (r.${ident(status.columnName!)} IS NULL OR r.${ident(status.columnName!)} <> ALL(${`{${closed.join(",")}}`}::uuid[]))
        AND NOT EXISTS (SELECT 1 FROM suite_event_outbox o WHERE o.id = 'sechura-late-' || r.id || '-' || replace(${day}, '-', ''))
      ORDER BY r.id LIMIT ${BATCH}`);
    let n = 0;
    for (const r of late) if (await tellSuite(tx, "sechura.item.late", { itemId: r.id, boardId: r.board_id }, `late-${r.id}-${r.due.replaceAll("-", "")}`)) n++;
    return n;
  });
  return told;
}
