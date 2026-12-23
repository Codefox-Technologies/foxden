import { sql } from "drizzle-orm";
import type { MonthFigures } from "@codefox/shared/contracts/month.ts";
import { ident } from "@/lib/core/ddl/manager";
import { loadWorkspaceTypeDefs } from "@/lib/core/defs";
import { dueExpr } from "@/lib/core/mywork/my-work";
import { todayIn } from "@/lib/core/query/list";
import { rolesOf } from "@/lib/core/roles";
import { one, rows, withReadSnapshot } from "@/lib/db/tx";

/**
 * A count over every board in use, private ones too, and nothing else about them. Only a type whose
 * deadline is tracked by a status counts: a date on anything else passes without anything being late.
 */
export async function workMonth(): Promise<MonthFigures> {
  return withReadSnapshot(async (tx) => {
    let late = 0;
    for (const ws of await rows<{ id: string; timezone: string }>(tx, sql`SELECT id, timezone FROM workspace`)) {
      const today = todayIn(ws.timezone);
      for (const type of await loadWorkspaceTypeDefs(tx, ws.id)) {
        const { field, status } = rolesOf(type).deadline;
        const closed = (status ? type.stages.get(status.id) ?? [] : []).filter((s) => s.category === "done" || s.category === "cancelled");
        if (!field || !status || !closed.length) continue;
        const column = sql`r.${ident(status.columnName!)}`;
        const found = await one<{ n: number }>(tx, sql`
          SELECT count(*)::int AS n FROM ${ident(type.tableName)} r JOIN board b ON b.id = r.board_id AND b.archived_at IS NULL
          WHERE r.archived_at IS NULL AND ${dueExpr(field, ws.timezone)} < ${today}
            AND (${column} IS NULL OR ${column} <> ALL(ARRAY[${sql.join(closed.map((s) => sql`${s.id}`), sql`, `)}]::uuid[]))`);
        late += found?.n ?? 0;
      }
    }
    return { work_late: { now: { count: late } } };
  });
}
