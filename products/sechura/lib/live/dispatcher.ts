import { randomBytes } from "node:crypto";
import { logError } from "@/lib/ops/log";
import type postgres from "postgres";
import { pgClient } from "@/lib/db/client";

/**
 * Record events get their sequence id before commit, so they can commit out of order. The delivery cursor
 * is a separate, gapless `delivery_seq`, assigned only to events no still-running transaction can
 * overtake. A pass is one short transaction: take the pass lock (a transaction-scoped advisory lock: no
 * xid, so it never holds its own horizon back); in ONE statement compute the horizon and read the events
 * below it; insert the deliveries, move the frontier and NOTIFY, which Postgres sends only after COMMIT.
 * THE HORIZON is per database: `pg_snapshot_xmin` is cluster-wide, so a writer in any other database would
 * pause delivery for everyone. It is the lowest in-progress xid NOT positively known to belong to another
 * database, else the snapshot's xmax; the fallback is always the safe answer. A long writer in THIS
 * database delays delivery, never skips it.
 */

export const DISPATCHER_ELECTION_KEY = 0x5ec4_0010; // Session lock: which process runs passes
export const DISPATCHER_PASS_KEY = 0x5ec4_0011; // Xact lock: one pass at a time, always
export const DELIVERED_CHANNEL = "sechura_live_delivered";
export const WAKE_CHANNEL = "sechura_live_wake";
export const ACCESS_CHANNEL = "sechura_live_access";
/** Somebody's bell has something new: who, and the record or board it is about. */
export const NOTICE_CHANNEL = "sechura_live_notice";
/** A cursor behind the retained deliveries gets `resync`. */
export const RETENTION = "24 hours";

export interface PassResult {
  /** Events assigned by this pass, over every workspace. */
  assigned: number;
  /** 0 when none. */
  heldForMs: number;
  holderXid: string | null;
  /** Because the pass detected a restore. */
  rotated: string[];
}

type Sql = postgres.Sql;

export async function ensureStream(sql: Sql, workspaceId: string): Promise<void> {
  await sql`INSERT INTO live_stream (workspace_id, stream_incarnation) VALUES (${workspaceId}, gen_random_uuid())
            ON CONFLICT (workspace_id) DO NOTHING`;
}

/** This process's view. */
let holder: { xid: string; since: number } | null = null;

/** Safe to call from anywhere: the pass lock serialises passes. */
export async function dispatchPass(sql: Sql = pgClient()): Promise<PassResult> {
  const workspaces = await sql<Array<{ id: string }>>`
    SELECT w.id FROM workspace w`;
  for (const w of workspaces) await ensureStream(sql, w.id);
  let assigned = 0;
  let blocker: string | null = null;
  const rotated: string[] = [];
  for (const w of workspaces) {
    // One workspace's failure never starves the others.
    try {
      const r = await passFor(sql, w.id);
      assigned += r.assigned;
      blocker ??= r.blocker;
      if (r.rotated) rotated.push(w.id);
    } catch (e) {
      logError(`[live] dispatcher pass for workspace ${w.id} failed`, e);
    }
  }
  if (blocker === null) holder = null;
  else if (holder?.xid !== blocker) holder = { xid: blocker, since: Date.now() };
  return { assigned, heldForMs: holder ? Date.now() - holder.since : 0, holderXid: holder?.xid ?? null, rotated };
}

/** For the operator's log. */
export async function describeHolder(sql: Sql, xid: string): Promise<string> {
  const [a] = await sql<[{ pid: number; application_name: string; usename: string | null; xact_start: Date | null; state: string | null }?]>`
    SELECT pid, application_name, usename, xact_start, state FROM pg_stat_activity
    WHERE datid = (SELECT oid FROM pg_database WHERE datname = current_database())
      AND backend_xid::text = (${xid}::numeric % 4294967296)::text`;
  if (!a) return `xid ${xid} (a prepared transaction, or already gone)`;
  return `pid ${a.pid} (${a.application_name || "no application_name"}, role ${a.usename ?? "?"}, ${a.state ?? "?"}, transaction open since ${a.xact_start ? new Date(a.xact_start).toISOString() : "?"})`;
}

async function passFor(sql: Sql, workspaceId: string): Promise<{ assigned: number; blocker: string | null; rotated?: boolean }> {
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(${DISPATCHER_PASS_KEY})`;
    // A frontier past this cluster's xmax means the stream was restored from a cluster whose xid counter ran
    // further. Every new event would sit below it and never be assigned: rotate instead.
    const [future] = await tx<[{ ahead: boolean }?]>`
      SELECT frontier > pg_snapshot_xmax(pg_current_snapshot()) AS ahead FROM live_stream WHERE workspace_id = ${workspaceId}`;
    if (future?.ahead) {
      console.warn(`[live] workspace ${workspaceId}: stream frontier is ahead of this cluster (a restore); rotating the stream`);
      await rotateIn(tx as unknown as Sql, workspaceId);
      return { assigned: 0, blocker: null, rotated: true };
    }
    const found = await tx.unsafe<Array<{
      horizon: string; blocker: string | null; next_seq: string; id: string | null; record_id: string | null; board_id: string | null; kind: string | null;
    }>>(`
      WITH snap AS (SELECT pg_current_snapshot() AS s),
      here AS (SELECT oid FROM pg_database WHERE datname = current_database()),
      blockers AS (
        SELECT x FROM snap, pg_snapshot_xip(snap.s) AS x
        WHERE NOT EXISTS (
                SELECT 1 FROM pg_stat_activity a
                WHERE a.backend_xid IS NOT NULL AND a.datid IS NOT NULL AND a.datid <> (SELECT oid FROM here)
                  AND a.backend_xid::text = (x::text::numeric % 4294967296)::text)
          AND NOT EXISTS (
                SELECT 1 FROM pg_prepared_xacts p
                WHERE p.database <> current_database()
                  AND p.transaction::text = (x::text::numeric % 4294967296)::text)
      ),
      h AS (
        SELECT (SELECT min(x) FROM blockers) AS blocker, pg_snapshot_xmax(snap.s) AS xmax FROM snap
      ),
      st AS (SELECT frontier, event_floor, next_seq FROM live_stream WHERE workspace_id = $1)
      SELECT coalesce(h.blocker, h.xmax)::text AS horizon, h.blocker::text AS blocker, st.next_seq::text AS next_seq,
             e.id::text AS id, e.record_id, e.board_id, e.kind
      FROM h CROSS JOIN st
      LEFT JOIN LATERAL (
        SELECT e.id, e.record_id, e.board_id, e.kind, e.local_txid
        FROM record_event e
        WHERE e.workspace_id = $1 AND NOT e.historical AND e.id > st.event_floor
          AND e.local_txid >= st.frontier AND e.local_txid < coalesce(h.blocker, h.xmax)
      ) e ON TRUE
      ORDER BY e.local_txid, e.id`, [workspaceId]);
    const head = found[0];
    if (!head) return { assigned: 0, blocker: null }; // No stream row (workspace just deleted)
    const ready = found.filter((r) => r.id !== null);
    if (ready.length === 0) {
      await tx`UPDATE live_stream SET frontier = GREATEST(frontier, ${head.horizon}::xid8) WHERE workspace_id = ${workspaceId}`;
      return { assigned: 0, blocker: head.blocker };
    }
    const first = Number(head.next_seq);
    const mark = randomBytes(6).toString("hex");
    const values = ready.map((e, k) => ({
      workspace_id: workspaceId, delivery_seq: first + k, event_id: e.id!, record_id: e.record_id!, board_id: e.board_id!, kind: e.kind!, pass_mark: mark,
    }));
    for (let i = 0; i < values.length; i += 5_000) await tx`INSERT INTO live_delivery ${tx(values.slice(i, i + 5_000))}`;
    await tx`UPDATE live_stream SET next_seq = ${first + ready.length}, frontier = GREATEST(frontier, ${head.horizon}::xid8)
             WHERE workspace_id = ${workspaceId}`;
    await tx`SELECT pg_notify(${DELIVERED_CHANNEL}, ${workspaceId})`;
    return { assigned: ready.length, blocker: head.blocker };
  });
}

/** A cursor that pointed into them now gets `resync`. */
export async function pruneDeliveries(sql: Sql = pgClient()): Promise<number> {
  const r = await sql`DELETE FROM live_delivery WHERE assigned_at < now() - ${RETENTION}::interval`;
  return r.count;
}

/**
 * Every restore or rollback calls this, with the fence up. Outstanding cursors get `resync`; the frontier
 * restarts at this cluster's horizon (the old cluster's xids mean nothing here); restored history is below
 * `event_floor` and never emits.
 */
export async function rotateStreamIncarnation(workspaceId: string, sql: Sql = pgClient()): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(${DISPATCHER_PASS_KEY})`;
    await tx`INSERT INTO live_stream (workspace_id, stream_incarnation) VALUES (${workspaceId}, gen_random_uuid())
             ON CONFLICT (workspace_id) DO NOTHING`;
    await rotateIn(tx as unknown as Sql, workspaceId);
  });
}

/** Only if the stream is still at `incarnation`, so several hubs seeing the same rewind rotate once. */
export async function rotateIfIncarnation(workspaceId: string, incarnation: string, sql: Sql = pgClient()): Promise<boolean> {
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(${DISPATCHER_PASS_KEY})`;
    const [cur] = await tx<[{ stream_incarnation: string }?]>`SELECT stream_incarnation FROM live_stream WHERE workspace_id = ${workspaceId}`;
    if (cur?.stream_incarnation !== incarnation) return false;
    console.warn(`[live] workspace ${workspaceId}: delivery positions moved back (a restore without a rotation); rotating the stream`);
    await rotateIn(tx as unknown as Sql, workspaceId);
    return true;
  });
}

/** The caller's transaction already holds the pass lock. */
async function rotateIn(tx: Sql, workspaceId: string): Promise<void> {
  await tx`DELETE FROM live_delivery WHERE workspace_id = ${workspaceId}`;
  await tx`
    UPDATE live_stream SET stream_incarnation = gen_random_uuid(), rotated_at = now(),
      frontier = pg_snapshot_xmin(pg_current_snapshot()),
      event_floor = coalesce((SELECT max(id) FROM record_event WHERE workspace_id = ${workspaceId}), 0)
    WHERE workspace_id = ${workspaceId}`;
  await tx`SELECT pg_notify(${DELIVERED_CHANNEL}, ${workspaceId})`;
}
