import { beforeEach, describe, expect, it } from "vitest";
import { db, sql } from "@/lib/db/client";
import { heartbeatEngine } from "@/lib/engine/lease";
import { ensureProfileV } from "@/lib/engine/voicemail";
import { callFixture } from "@/lib/test/calls";
import { ownerSql } from "@/lib/test/db";
import { sweepNoteRetention } from "./retention";

/**
 * Full review (database I3): retention cleared `wrapup_notes`, but the note had other copies — the worklist item a
 * wrap-up closes (`done_note`), the callback booked on the call (`note`), and the `call.completed` body Cape keeps of
 * what it sent Fennec (`note`, and the caller's number). Fennec's body was cleared only when a recording was deleted,
 * so an unrecorded call kept both for good. They now go on the note's clock, with the same legal-hold rule.
 *
 * Full review (database C1): the wrap-up-note sweep ran its whole scan inside one engine decision, so it held the
 * engine-lease row while it read every kept note. A year in, at a call centre's volume, that stalled every call decision
 * and the heartbeat past `ENGINE_LEASE_MS`, and the engine lost its lease and crash-looped. The sweep now takes no lease:
 * it finds its candidates through an index on the note's age, and clears them in short batches by key.
 */
let f: Awaited<ReturnType<typeof callFixture>>;
const NOTE = "secret note: card ends 4242";
const CALLER = "+27820000077";
let user: string;

/** A closed, unrecorded call `ageDays` old with every copy of its note. */
async function call(id: string, ageDays: number, opts: { callbackState?: "closed" | "pending" } = {}) {
  const age = sql`now() - ${ageDays} * interval '1 day'`;
  await sql`INSERT INTO interactions (id, tenant_id, client_id, direction, state, started_at, closed_at)
    VALUES (${id}, ${f.tenantId}, 'cli_calls', 'inbound', 'closed', ${age}, ${age})`;
  await sql`INSERT INTO call_events (id, tenant_id, client_id, interaction_id, type, payload, leader_epoch, recorded_at)
    VALUES (${"evt_" + id}, ${f.tenantId}, 'cli_calls', ${id}, 'wrapup.recorded', '{"hasNote": true}', ${f.worker.engine.leaderEpoch}, ${age})`;
  await sql`INSERT INTO wrapup_notes (event_id, interaction_id, tenant_id, note, created_at) VALUES (${"evt_" + id}, ${id}, ${f.tenantId}, ${NOTE}, ${age})`;
  await sql`INSERT INTO worklist_items (id, tenant_id, client_id, interaction_id, kind, reason, state, done_by, done_at, done_note, created_at)
    VALUES (${"wli_" + id}, ${f.tenantId}, 'cli_calls', ${id}, 'missed', 'abandoned', 'done', ${user}, ${age}, ${NOTE}, ${age})`;
  const closed = (opts.callbackState ?? "closed") === "closed";
  await sql`INSERT INTO callbacks (id, tenant_id, client_id, interaction_id, e164, purpose, owner_kind, due_at, zone, zone_source, note, state,
      created_by, created_at, due_marked_at, closed_at, closed_by, close_reason)
    VALUES (${"cbk_" + id}, ${f.tenantId}, 'cli_calls', ${id}, ${CALLER}, 'reply', 'team', ${age}, 'Africa/Johannesburg', 'number', ${NOTE},
      ${closed ? "closed" : "pending"}, ${user}, ${age}, ${closed ? age : null}, ${closed ? age : null}, ${closed ? user : null}, ${closed ? "done" : null})`;
  const body = { v: 1, source: "cape", type: "call.completed", orgId: "org_cape.test", id, externalNumber: CALLER, note: NOTE, result: "answered" };
  await sql`INSERT INTO fennec_deliveries (id, tenant_id, client_id, interaction_id, event_type, event_id, idempotency_key, trigger, body, state, created_at)
    VALUES (${"fdl_" + id}, ${f.tenantId}, 'cli_calls', ${id}, 'call.completed', ${id}, ${"cape:call.completed:" + id}, 'wrap-up', ${JSON.stringify(body)}::jsonb,
      'delivered', ${age})`;
}

/** `n` calls with a kept note each, `ageDays` old (the call and its note). */
async function notes(prefix: string, n: number, ageDays: number) {
  await sql`INSERT INTO interactions (id, tenant_id, client_id, direction, state, started_at, closed_at)
    SELECT ${prefix} || g, ${f.tenantId}, 'cli_calls', 'inbound', 'closed', now() - ${ageDays} * interval '1 day', now() - ${ageDays} * interval '1 day'
    FROM generate_series(1, ${n}) g`;
  // Fresh statistics before each foreign-key-checked insert: planned against a just-truncated table, each check scans.
  await ownerSql`ANALYZE interactions`;
  await sql`INSERT INTO call_events (id, tenant_id, client_id, interaction_id, type, payload, leader_epoch, recorded_at)
    SELECT 'evt_' || ${prefix} || g, ${f.tenantId}, 'cli_calls', ${prefix} || g, 'wrapup.recorded', '{"hasNote": true}', ${f.worker.engine.leaderEpoch},
      now() - ${ageDays} * interval '1 day' FROM generate_series(1, ${n}) g`;
  await ownerSql`ANALYZE call_events`;
  await sql`INSERT INTO wrapup_notes (event_id, interaction_id, tenant_id, note, created_at)
    SELECT 'evt_' || ${prefix} || g, ${prefix} || g, ${f.tenantId}, 'call me back about the invoice', now() - ${ageDays} * interval '1 day'
    FROM generate_series(1, ${n}) g`;
}

/** Every place the note or the number could still be, for one call. */
async function copies(id: string) {
  const [row] = await sql<{ note: string | null; done_note: string | null; callback_note: string | null; body: Record<string, unknown> }[]>`
    SELECT (SELECT note FROM wrapup_notes WHERE interaction_id = ${id}) AS note,
      (SELECT done_note FROM worklist_items WHERE interaction_id = ${id}) AS done_note,
      (SELECT note FROM callbacks WHERE interaction_id = ${id}) AS callback_note,
      (SELECT body FROM fennec_deliveries WHERE interaction_id = ${id}) AS body`;
  return row;
}

beforeEach(async () => {
  f = await callFixture();
  user = await f.user("lee@cape.test", "Lee");
});

describe("database I3: retention reaches every copy of the note, and the caller's number Cape sent Fennec", () => {
  it("an unrecorded call past retention keeps no note text anywhere, and Fennec's copy loses the number; one inside keeps all", async () => {
    await call("int_oldxxxxxxxxxxxxx", 400);
    await call("int_newxxxxxxxxxxxxx", 30);
    expect(await sweepNoteRetention()).toMatchObject({ deleted: 1 });
    expect(await copies("int_oldxxxxxxxxxxxxx")).toEqual({ note: null, done_note: null, callback_note: null,
      body: expect.objectContaining({ note: null, externalNumber: null, orgId: "org_cape.test", id: "int_oldxxxxxxxxxxxxx" }) });
    const [{ hits }] = await sql<{ hits: number }[]>`SELECT
      (SELECT count(*) FROM wrapup_notes WHERE note = ${NOTE}) + (SELECT count(*) FROM worklist_items WHERE done_note = ${NOTE})
      + (SELECT count(*) FROM callbacks WHERE note = ${NOTE}) + (SELECT count(*) FROM fennec_deliveries WHERE body::text LIKE ${"%" + NOTE + "%"}) AS hits`;
    expect(Number(hits)).toBe(4); // the recent call's four copies, and only those
    expect(await copies("int_newxxxxxxxxxxxxx")).toEqual({ note: NOTE, done_note: NOTE, callback_note: NOTE,
      body: expect.objectContaining({ note: NOTE, externalNumber: CALLER }) });
    // A second pass finds nothing left to clear.
    expect(await sweepNoteRetention()).toMatchObject({ deleted: 0 });
  });

  it("a call with a recording under legal hold keeps every copy", async () => {
    await call("int_heldxxxxxxxxxxxx", 400);
    await db.transaction(tx => ensureProfileV(tx));
    await sql`INSERT INTO recordings (id, interaction_id, profile_id, mode, policy_version, notice_requirement, retention_class, legal_hold, state)
      VALUES ('rec_heldxxxxxxxxxxxx', 'int_heldxxxxxxxxxxxx', 'twilio-v-voicemail', 'auto', 't', 't', 't', 'yes', 'imported')`;
    await sweepNoteRetention();
    expect(await copies("int_heldxxxxxxxxxxxx")).toEqual({ note: NOTE, done_note: NOTE, callback_note: NOTE,
      body: expect.objectContaining({ note: NOTE, externalNumber: CALLER }) });
  });

  it("a callback still open keeps its note: it is the work an agent has yet to do", async () => {
    await call("int_openxxxxxxxxxxxx", 400, { callbackState: "pending" });
    await sweepNoteRetention();
    expect(await copies("int_openxxxxxxxxxxxx")).toMatchObject({ note: null, done_note: null, callback_note: NOTE });
  });
});

describe("database C1: the note sweep never holds the engine lease", () => {
  it("clears due notes while a decision holds the engine lease row, and a heartbeat is not held up", async () => {
    await notes("int_kept", 3, 30);
    await notes("int_due", 3, 400);
    // A decision holds the lease row `FOR UPDATE` for as long as it runs. A sweep that took the lease (C1 ran its scan
    // inside `decide()`) waits behind it: seen in pg_stat_activity as blocked by this transaction, at any number of notes.
    let release!: () => void;
    const released = new Promise<void>(r => { release = r; });
    let holder!: (pid: number) => void;
    const holding = new Promise<number>(r => { holder = r; });
    const decision = sql.begin(async tx => {
      await tx`SELECT 1 FROM engine_leases WHERE epoch = ${f.worker.engine.leaderEpoch} FOR UPDATE`;
      holder((await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0].pid);
      await released;
    });
    const pid = await holding;
    try {
      const pass = sweepNoteRetention();
      let over = false;
      void pass.finally(() => { over = true; }).catch(() => {});
      const blocked = (async () => {
        while (!over) {
          const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid))`;
          if (n > 0) return "waits behind the decision's lease lock";
          await sql`SELECT pg_sleep(0.02)`;
        }
        return pass;
      })();
      expect(await Promise.race([pass, blocked])).toMatchObject({ deleted: 3 });
    } finally { release(); await decision; }
    expect(await sql`SELECT count(*)::int AS n FROM wrapup_notes WHERE note IS NOT NULL`).toEqual([{ n: 3 }]);
    const t0 = performance.now();
    const beat = heartbeatEngine(f.worker.engine);
    const again = sweepNoteRetention();
    await beat;
    expect(performance.now() - t0).toBeLessThan(1000);
    await again;
  });

  it("due notes are cleared in batches; the kept ones stay", async () => {
    await notes("int_kept", 3, 30);
    await notes("int_due", 1_200, 400);
    expect(await sweepNoteRetention({ batch: 500 })).toMatchObject({ deleted: 1_200 });
    expect(await sql`SELECT count(*)::int AS n FROM wrapup_notes WHERE note IS NOT NULL`).toEqual([{ n: 3 }]);
    expect(await sql`SELECT count(*)::int AS n FROM wrapup_notes WHERE deleted_reason = 'retention' AND note IS NULL`).toEqual([{ n: 1_200 }]);
    expect(await sweepNoteRetention()).toMatchObject({ deleted: 0 });
  });
});
