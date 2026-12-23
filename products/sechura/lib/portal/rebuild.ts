import { sql } from "drizzle-orm";
import { ident } from "@/lib/core/ddl/manager";
import { loadTypeDefsForWrite } from "@/lib/core/defs";
import type { Id } from "@/lib/core/types";
import { one, rows, withCommandTx } from "@/lib/db/tx";
import { reliersOn, reproject } from "./projection";

/**
 * Writes every record of the board at the new generation beside the old rows (which no policy shows), in
 * batches, then publishes it in one UPDATE; the client sees "updating" until then, never a stale row.
 * Two passes: each record once without cascading (every one would count as changed), then everything that
 * relies on any of them.
 * Writers keep projecting at the target generation meanwhile; a record's advisory lock keeps a batch and a
 * writer from interleaving its rows. The publish is a compare-and-set on the target, so a superseded run
 * can never publish.
 */
export const REBUILD_BATCH = 250;

export interface RebuildPayload { workspaceId: Id; boardId: Id; target: number }

export async function rebuildBoard(p: RebuildPayload, opts: { batch?: number } = {}): Promise<"published" | "superseded"> {
  const batch = opts.batch ?? REBUILD_BATCH;
  let after = "00000000-0000-0000-0000-000000000000";
  const dependents = new Set<Id>();
  const linkers = new Set<Id>();
  for (;;) {
    const step = await withCommandTx(async (tx) => {
      const g = await one<{ target: number }>(tx, sql`SELECT target FROM portal_generation WHERE board_id = ${p.boardId}`);
      if (!g || Number(g.target) !== p.target) return "superseded" as const;
      const b = await one<{ object_type_id: Id }>(tx, sql`SELECT object_type_id FROM board WHERE id = ${p.boardId}`);
      if (!b) return "superseded" as const;
      // The type's shared gate: a conversion never rewrites the table under a batch.
      const defs = await loadTypeDefsForWrite(tx, b.object_type_id);
      const ids = (await rows<{ id: Id }>(tx, sql`
        SELECT id FROM ${ident(defs.tableName)} WHERE board_id = ${p.boardId} AND id > ${after}::uuid ORDER BY id LIMIT ${batch}`)).map((r) => r.id);
      if (!ids.length) return "done" as const;
      await reproject(tx, ids, { history: "full", cascade: false });
      const r = await reliersOn(tx, ids);
      for (const id of r.dependents) dependents.add(id);
      for (const id of r.linkers) linkers.add(id);
      return ids.at(-1)!;
    });
    if (step === "superseded") return "superseded";
    if (step === "done") break;
    after = step;
  }
  // Nothing else of a linker's can have changed.
  const settle: Array<[Id[], "full" | "links"]> = [
    [[...dependents].sort(), "full"],
    [[...linkers].filter((id) => !dependents.has(id)).sort(), "links"],
  ];
  for (const [list, history] of settle) for (let i = 0; i < list.length; i += batch) {
    const step = await withCommandTx(async (tx) => {
      const g = await one<{ target: number }>(tx, sql`SELECT target FROM portal_generation WHERE board_id = ${p.boardId}`);
      if (!g || Number(g.target) !== p.target) return "superseded" as const;
      await reproject(tx, list.slice(i, i + batch), { history, cascade: false });
      return "ok" as const;
    });
    if (step === "superseded") return "superseded";
  }
  return withCommandTx(async (tx) => {
    const done = await one<{ board_id: Id }>(tx, sql`
      UPDATE portal_generation SET live = target, published_at = now()
      WHERE board_id = ${p.boardId} AND target = ${p.target} RETURNING board_id`);
    if (!done) return "superseded" as const;
    // Rows of other generations are invisible from here on.
    for (const t of ["portal_record", "portal_value", "portal_link", "portal_event_field", "portal_comment", "portal_approval"] as const)
      await tx.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE board_id = ${p.boardId} AND generation <> ${p.target}`);
    await tx.execute(sql`DELETE FROM portal_reference_grant WHERE source_board_id = ${p.boardId} AND generation <> ${p.target}`);
    return "published" as const;
  });
}

export async function rebuildJob(payload: Record<string, unknown>): Promise<void> {
  await rebuildBoard({ workspaceId: String(payload.workspaceId), boardId: String(payload.boardId), target: Number(payload.target) });
}
