/**
 * A year of calls: what Reports cost at Codefox scale and at BPO scale
 * (plan 02 P6, stage 4d). Run it against a DISPOSABLE database only — its
 * name must contain "load" — restored from a copy of a real Cape database
 * (the projector and history stages clone that database's own calls):
 *
 *   createdb cape_load_b && pg_dump cape_dev | psql cape_load_b && DATABASE_URL=… node scripts/db-migrate.mjs
 *   DATABASE_URL=…/cape_load_b npx tsx scripts/reports-load.ts seed --scale b [--days 365] [--facts-days 30]
 *   DATABASE_URL=…/cape_load_b npx tsx scripts/reports-load.ts measure [--runs 40] [--slot-runs 10]
 *   DATABASE_URL=…/cape_load_b npx tsx scripts/reports-load.ts projector [--rate 50] [--seconds 180] [--burst 20000]
 *   DATABASE_URL=…/cape_load_b npx tsx scripts/reports-load.ts history [--calls 500] [--background 1000000] [--runs 40]
 *   DATABASE_URL=…/cape_load_b npx tsx scripts/reports-load.ts sizes
 *
 * What is real and what is synthetic, exactly:
 *
 *  - `seed` writes the year **as the projector's own tables**, not as calls:
 *    visit, contact and worklist facts are generated in SQL from a fixed
 *    call mix (below), and the five bucket tables are their fold, written in
 *    SQL. Facts are kept only for the last `--facts-days` (a full BPO year of
 *    facts is ~10 GB the box cannot spare; buckets do not need them). No
 *    `interactions` or `call_events` rows are written for the year. Then
 *    `report_slots` rows, and the **real projector** draws and rolls up every
 *    day (`redrawDays`, `rollupDays`). Two checks prove the synthetic fold is
 *    the projector's: a sample of slots is recomputed by the real
 *    `rebucketStale` and must come back unchanged (version not bumped), and
 *    every current day's rollup must equal the sum of its slots.
 *    Scale a: 1 client, 2 lines, 2 queues, 400 calls a day. Scale b: 12
 *    clients × 3 lines × 3 queues, 30 000 calls a day (2 500 per client).
 *    The mix: 85 % of calls 08:00–18:00 local, the rest over 24 h; outside
 *    07:00–20:00 nine in ten meet closed hours (no visit). Of the rest: 2 %
 *    nobody logged in (rejected-empty), 78 % answered (wait exponential, mean
 *    22 s, capped 10 min; 4 % bounded; 10 % then transferred to a second
 *    queue), 11 % abandoned (wait 0–150 s, bounded — every abandon is since
 *    0024), 7 % timed out at 120 s, 2 % unknown exit. One queue per client ran
 *    T = 30 s until 120 days ago (a T change: "mixed definitions"). One caller
 *    in 13 is withheld. Every missed contact leaves a worklist item; 19 in 20
 *    are cleared 5 min – 48 h later. Stage 4c (plan 02 P5): every answered
 *    call is an agent's (`agents` per client, users `usr_ld_*`), a transfer
 *    answered again a second agent's; 1 in 5 held 30 s; 1 in 50 untimed (no
 *    join time); wrap 20–120 s, 1 in 20 inferred at the 300 s grace; each
 *    cleared worklist item cleared by one of the client's agents. Agent facts,
 *    cleared facts and agent buckets are written like the others.
 *    Stage 10 P2: every agent dials `OUTBOUND_PER_AGENT` (80) calls a day, 08:00–17:00 local, over two campaigns and none
 *    (the mix is at `go` below); attempt facts and attempt buckets are written like the others.
 *  - `projector` clones the database's **own real calls** (closed inbound
 *    calls the engine recorded, ≤ 10 minutes long): all their engine rows —
 *    interaction, legs, queue visits, caller number, worklist item — with
 *    new ids, moved to now and onto the load clients, and then their
 *    `call_events` one by one at each event's own offset in the original
 *    call, at `--rate` events a second overall. Synthetic: a clone's engine
 *    rows are written whole when it starts (in real life they change as the
 *    call goes); its events still arrive over its real timeline, so it is
 *    re-derived on every pass that sees one of them, as in real life. The
 *    projector runs as the worker runs it: a pass every 2 s.
 *  - `history` clones `--calls` real calls onto one presented number (one
 *    keyed number, spread over the year), and writes `--background`
 *    synthetic calls from other numbers: an `interactions` row and a
 *    `caller_numbers` row each, no legs and no events.
 *
 * Every stage prints its numbers; `--out <file>` appends them as JSON lines.
 */
import { appendFileSync } from "node:fs";
import { parseArgs } from "node:util";

// The app's modules check their environment on first use; a load database needs none of the real secrets.
process.env.BASE_URL ??= "https://reports-load.invalid";
process.env.ORG_NAME ??= "Reports load";
process.env.APP_SECRET ??= "reports-load-" + "k7Qm2xVb9Lp4Rt8Wz1Nc6Hd3Fg5Js0Ya";

const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: {
  scale: { type: "string" }, days: { type: "string", default: "365" }, "facts-days": { type: "string", default: "30" },
  runs: { type: "string", default: "40" }, "slot-runs": { type: "string", default: "10" }, rate: { type: "string", default: "50" }, seconds: { type: "string", default: "180" },
  burst: { type: "string", default: "0" }, calls: { type: "string", default: "500" }, background: { type: "string", default: "1000000" },
  out: { type: "string" },
} });
const command = positionals[0];

// Stage 4c: `agents` per client — about 80 answered calls an agent a day at either scale.
/** Stage 10 P2: outbound dials an agent a day (about Bastian's day on power dial). */
const OUTBOUND_PER_AGENT = 80;
const SCALES = { a: { clients: 1, lines: 2, queues: 2, perClient: 400, agents: 4 }, b: { clients: 12, lines: 3, queues: 3, perClient: 2_500, agents: 24 } } as const;
const pad = (n: number) => String(n).padStart(2, "0");
const ms = (t0: number) => Math.round(performance.now() - t0);
function stats(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b), at = (p: number) => s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)];
  return { n: s.length, p50: Math.round(at(0.5)), p95: Math.round(at(0.95)), max: Math.round(s[s.length - 1]) };
}

async function main() {
  const { db, sql } = await import("@/lib/db/client");
  const { reportingZone } = await import("@/lib/reports/reporting-zone");
  const { soleTenantId } = await import("@/lib/worklist/query");
  const project = await import("@/lib/reports/project");
  const read = await import("@/lib/reports/read");
  const zoneLib = await import("@/lib/reports/zone");
  const { sql: dsql } = await import("drizzle-orm");

  const [{ name }] = await sql<{ name: string }[]>`SELECT current_database() AS name`;
  if (!/load/.test(name)) throw new Error(`refusing: database "${name}" — this script writes a synthetic year; its name must contain "load"`);
  const log = (stage: string, data: Record<string, unknown>) => {
    console.log(`${stage}: ${JSON.stringify(data)}`);
    if (opt.out) appendFileSync(opt.out, JSON.stringify({ at: new Date().toISOString(), db: name, stage, ...data }) + "\n");
  };
  const zone = await reportingZone();
  const tenantId = await soleTenantId();
  if (!tenantId) throw new Error("needs exactly one tenant (restore a copy of a real Cape database first)");
  const loadClients = async () => (await sql<{ id: string }[]>`SELECT id FROM clients WHERE id LIKE 'cli_ld_%' ORDER BY id`).map(r => r.id);
  const today = zoneLib.localDateOf(Date.now(), zone);

  async function seed() {
    const scale = SCALES[opt.scale as keyof typeof SCALES];
    if (!scale) throw new Error("--scale a|b");
    if ((await loadClients()).length) throw new Error("already seeded (cli_ld_* clients exist): use a fresh copy");
    const days = Number(opt.days), factsDays = Number(opt["facts-days"]);
    for (let c = 1; c <= scale.clients; c++) {
      await sql`INSERT INTO clients (id, tenant_id, name) VALUES (${`cli_ld_${pad(c)}`}, ${tenantId}, ${`Load client ${c}`})`;
      for (let l = 1; l <= scale.lines; l++)
        await sql`INSERT INTO numbers (id, e164, tenant_id, client_id, label) VALUES (${`num_ld_${pad(c)}_${l}`}, ${`+1999${opt.scale === "a" ? 1 : 2}${pad(c)}0000${l}`},
          ${tenantId}, ${`cli_ld_${pad(c)}`}, ${`Client ${c} line ${l}`})`;
      for (let q = 1; q <= scale.queues; q++)
        await sql`INSERT INTO queues (id, tenant_id, client_id, name, is_default) VALUES (${`que_ld_${pad(c)}_${q}`}, ${tenantId}, ${`cli_ld_${pad(c)}`},
          ${`Client ${c} queue ${q}`}, ${q === 1})`;
      for (let a = 1; a <= scale.agents; a++)
        await sql`INSERT INTO users (id, email, name) VALUES (${agentId(c, a)}, ${`${agentId(c, a)}@reports-load.invalid`}, ${`Agent ${c}-${a}`})`;
    }
    const tChange = new Date(Date.now() - 120 * 86_400_000).toISOString();
    const t0 = performance.now();
    for (let i = days - 1; i >= 0; i--) {
      const date = zoneLib.addDays(today, -i);
      const day = zoneLib.reportingDay(date, zone);
      await sql.begin(async tx => {
        await tx`SELECT setseed(${((days - i) % 1000) / 1000})`;
        await generateDay(tx, { dayStart: new Date(day.start).toISOString(), date: date.replaceAll("-", ""), scale, tChange, facts: i < factsDays });
      });
      if (i % 30 === 0) log("seed.progress", { date, elapsedS: Math.round((performance.now() - t0) / 1000) });
    }
    await sql.unsafe(`INSERT INTO report_slots (client_id, slot_start, tenant_id, stale, stale_since, version, computed_at)
      SELECT client_id, slot_start, min(tenant_id), false, NULL, 1, now() FROM (
        ${["visit", "arrival", "contact", "worklist", "first_contact", "agent", "attempt"].map(t => `SELECT client_id, slot_start, tenant_id FROM report_${t}_buckets WHERE client_id LIKE 'cli_ld_%'`).join(" UNION ALL ")}
      ) s GROUP BY 1, 2 ON CONFLICT DO NOTHING`);
    const seeded = ms(t0);
    await sql`ANALYZE`;
    const t1 = performance.now();
    // Draw every day afresh, whatever the cursor says the days were drawn in.
    await sql`UPDATE report_cursor SET day_zone = NULL WHERE id = 'projector'`;
    await project.redrawDays(zone);
    let rolled = 0;
    for (;;) { const r = await project.rollupDays(undefined, 1000); rolled += r.rolled; if (r.failed) throw new Error("rollup failed"); if (!r.rolled) break; }
    const rollupMs = ms(t1);
    await sql`ANALYZE`;
    const counts = Object.fromEntries(await Promise.all(["report_visit_facts", "report_contact_facts", "report_visit_buckets", "report_arrival_buckets",
      "report_contact_buckets", "report_worklist_buckets", "report_first_contact_buckets", "report_slots", "report_days", "report_visit_days",
      "report_agent_facts", "report_agent_buckets", "report_agent_days", "report_agent_user_days",
      "report_attempt_facts", "report_attempt_buckets", "report_attempt_days"]
      .map(async t => [t, Number((await sql.unsafe(`SELECT count(*) AS n FROM ${t}`))[0].n)])));
    const [visits] = await sql<{ n: number }[]>`SELECT sum(entered)::float8 AS n FROM report_visit_buckets WHERE client_id LIKE 'cli_ld_%'`;
    log("seed", { scale: opt.scale, days, factsDays, visits: visits.n, seedMs: seeded, rolledDays: rolled, rollupMs, rows: counts });
    await verifySeed(factsDays);
  }

  type Scale = (typeof SCALES)[keyof typeof SCALES];
  /** usr_ld_CC_AAA: 20 characters, like every user id. */
  function agentId(c: number, a: number) { return `usr_ld_${pad(c)}_${String(a).padStart(3, "0")}xxxx`.slice(0, 20); }
  /** One local day of synthetic calls → facts (inside the facts window) and buckets (always), in one transaction. */
  async function generateDay(tx: Pick<typeof sql, "unsafe">, p: { dayStart: string; date: string; scale: Scale; tChange: string; facts: boolean }) {
    const now = new Date().toISOString();
    await tx.unsafe(`CREATE TEMP TABLE g ON COMMIT DROP AS
      WITH base AS (SELECT c, n, random() r0, random() r1, random() r2, random() r3, random() r4, random() r5, random() r6, random() r7, random() r8
          FROM generate_series(1, $3::int) c, generate_series(1, $2::int) n),
        t AS (SELECT *, $1::timestamptz + ((CASE WHEN r0 < 0.85 THEN 28800 + r1 * 36000 ELSE r1 * 86400 END) * 1000)::bigint * interval '1 millisecond' AS started_at,
          1 + floor(r2 * $4::int)::int AS line FROM base),
        f AS (SELECT *, CASE WHEN r7 < 0.9 AND extract(hour FROM started_at AT TIME ZONE $6) NOT BETWEEN 7 AND 19 THEN 'closed'
            WHEN r3 < 0.02 THEN 'rejected-empty' WHEN r3 < 0.80 THEN 'answered' WHEN r3 < 0.91 THEN 'abandoned' WHEN r3 < 0.98 THEN 'timed-out' ELSE 'unknown' END AS fate
          FROM t),
        w AS (SELECT *, CASE fate WHEN 'answered' THEN LEAST(600000, floor(-ln(1 - r4) * 22000))::bigint WHEN 'abandoned' THEN floor(r4 * 150000)::bigint
            WHEN 'timed-out' THEN 120000 + floor(r4 * 2000)::bigint WHEN 'rejected-empty' THEN 0::bigint END AS wait_ms,
          CASE fate WHEN 'answered' THEN CASE WHEN r5 < 0.04 THEN 'bounded' ELSE 'observed' END WHEN 'abandoned' THEN 'bounded' WHEN 'unknown' THEN 'unknown'
            WHEN 'closed' THEN NULL ELSE 'observed' END AS completeness,
          ((60 + r6 * 540) * 1000)::bigint AS talk_ms, fate = 'answered' AND r5 > 0.9 AS transferred, floor(r8 * 40000)::bigint AS wait2_ms FROM f)
      SELECT c, n, started_at, line, fate, wait_ms, completeness, talk_ms, transferred, wait2_ms, r6, r8,
        'cli_ld_' || lpad(c::text, 2, '0') AS client_id, 'num_ld_' || lpad(c::text, 2, '0') || '_' || line AS number_id,
        'que_ld_' || lpad(c::text, 2, '0') || '_' || line AS queue_id, 'que_ld_' || lpad(c::text, 2, '0') || '_' || (line % $5::int + 1) AS queue2_id,
        'int_ld_' || $7 || '_' || c || '_' || n AS interaction_id,
        started_at + (CASE fate WHEN 'answered' THEN wait_ms + talk_ms + CASE WHEN transferred THEN wait2_ms + talk_ms / 2 ELSE 0 END
          WHEN 'abandoned' THEN wait_ms WHEN 'timed-out' THEN wait_ms + 30000 WHEN 'unknown' THEN 90000 ELSE 30000 END) * interval '1 millisecond' AS closed_at
      FROM w`, [p.dayStart, p.scale.perClient, p.scale.clients, p.scale.lines, p.scale.queues, zone, p.date]);
    await tx.unsafe(`DELETE FROM g WHERE closed_at >= $1::timestamptz`, [now]);
    // Visits that left (BK-4: the slot they left), classed as metrics.classifyVisit does.
    await tx.unsafe(`CREATE TEMP TABLE gv ON COMMIT DROP AS
      WITH v AS (
        SELECT interaction_id || '_1' AS visit_id, interaction_id, client_id, queue_id, number_id, 'entry' AS cause, started_at AS entered_at,
          started_at + COALESCE(wait_ms, 60000) * interval '1 millisecond' AS exited_at, fate AS exit_reason, wait_ms, completeness FROM g WHERE fate <> 'closed'
        UNION ALL
        SELECT interaction_id || '_2', interaction_id, client_id, queue2_id, number_id, 'transfer', started_at + (wait_ms + talk_ms / 2) * interval '1 millisecond',
          started_at + (wait_ms + talk_ms / 2 + wait2_ms) * interval '1 millisecond', CASE WHEN r8 < 0.9 THEN 'answered' ELSE 'abandoned' END, wait2_ms,
          CASE WHEN r8 < 0.9 THEN 'observed' ELSE 'bounded' END FROM g WHERE transferred),
      k AS (SELECT v.*, CASE WHEN queue_id LIKE '%\\_1' AND entered_at < $2::timestamptz THEN 30 ELSE 20 END AS t, 5 AS s FROM v)
      SELECT visit_id, interaction_id, $1::text AS tenant_id, client_id, queue_id, number_id, cause,
        date_bin('15 minutes', exited_at, TIMESTAMPTZ '2000-01-01Z') AS slot_start, date_bin('15 minutes', entered_at, TIMESTAMPTZ '2000-01-01Z') AS entered_slot,
        exit_reason, wait_ms, completeness, t AS sl_threshold_s, s AS short_s,
        CASE exit_reason WHEN 'answered' THEN 'answered' WHEN 'abandoned' THEN CASE WHEN wait_ms IS NOT NULL AND wait_ms < s * 1000 THEN 'short' ELSE 'abandoned' END
          ELSE 'unserved' END AS class,
        exit_reason = 'answered' AND wait_ms IS NOT NULL AND wait_ms <= t * 1000 AS sl_met
      FROM k`, [tenantId, p.tChange]);
    // The contact (BK-4: arrivals by start, outcomes by close) and its first-contact facts (QM-3).
    await tx.unsafe(`CREATE TEMP TABLE gc ON COMMIT DROP AS
      SELECT interaction_id, $1::text AS tenant_id, client_id, number_id, date_bin('15 minutes', started_at, TIMESTAMPTZ '2000-01-01Z') AS start_slot,
        fate = 'closed' AS out_of_hours, date_bin('15 minutes', closed_at, TIMESTAMPTZ '2000-01-01Z') AS close_slot, closed_at,
        CASE fate WHEN 'answered' THEN 'handled' WHEN 'abandoned' THEN 'abandoned' WHEN 'timed-out' THEN CASE WHEN r6 < 0.6 THEN 'voicemail' ELSE 'timed-out' END
          WHEN 'rejected-empty' THEN CASE WHEN r6 < 0.5 THEN 'voicemail' ELSE 'rejected' END WHEN 'unknown' THEN 'unserved-unknown'
          ELSE CASE WHEN r6 < 0.5 THEN 'voicemail' ELSE 'closed-hours' END END AS outcome,
        CASE WHEN fate IN ('answered', 'abandoned') THEN 'customer-disconnect' WHEN fate = 'timed-out' AND r6 >= 0.6 THEN 'timed-out' WHEN r6 < 0.5 THEN 'voicemail-completed'
          ELSE 'unknown' END AS end_cause,
        CASE WHEN n % 13 = 0 THEN 'withheld' ELSE 'presented' END AS number_class,
        CASE WHEN fate <> 'closed' THEN queue_id END AS first_queue_id, CASE WHEN fate <> 'closed' THEN fate = 'answered' END AS served,
        CASE WHEN fate NOT IN ('closed', 'unknown') THEN wait_ms + CASE WHEN transferred THEN wait2_ms ELSE 0 END END AS e2e_wait_ms,
        CASE WHEN fate = 'closed' THEN NULL WHEN fate = 'unknown' THEN 'unknown'
          WHEN completeness = 'bounded' OR (transferred AND r8 >= 0.9) THEN 'bounded' ELSE 'observed' END AS e2e_completeness,
        r6, n
      FROM g`, [tenantId]);
    await tx.unsafe(`CREATE TEMP TABLE gw ON COMMIT DROP AS
      SELECT 'wli_' || substr(interaction_id, 5) AS item_id, interaction_id, tenant_id, client_id, number_id,
        CASE WHEN outcome = 'voicemail' THEN 'voicemail' ELSE 'missed' END AS kind, close_slot AS created_slot,
        CASE WHEN n % 20 <> 0 AND closed_at + (300 + r6 * r6 * r6 * 172800) * interval '1 second' < $1::timestamptz
          THEN date_bin('15 minutes', closed_at + (300 + r6 * r6 * r6 * 172800) * interval '1 second', TIMESTAMPTZ '2000-01-01Z') END AS done_slot,
        CASE WHEN n % 20 <> 0 AND closed_at + (300 + r6 * r6 * r6 * 172800) * interval '1 second' < $1::timestamptz
          THEN round((300 + r6 * r6 * r6 * 172800) * 1000)::bigint END AS clear_ms
      FROM gc WHERE outcome IN ('abandoned', 'voicemail', 'timed-out', 'closed-hours', 'rejected', 'unserved-unknown')`, [now]);
    // Stage 4c: each answered call's agent (and a transfer answered again, a second agent's), as lib/reports/agents.ts derives them.
    const agentSql = (n: string) => `'usr_ld_' || lpad(c::text, 2, '0') || '_' || lpad((${n} % $3::int + 1)::text, 3, '0') || 'xxxx'`;
    await tx.unsafe(`CREATE TEMP TABLE ga ON COMMIT DROP AS
      WITH seg AS (
        SELECT interaction_id, c, n, r6, client_id, number_id, ${agentSql("n")} AS user_id, started_at + wait_ms * interval '1 millisecond' AS joined_at,
          started_at + (wait_ms + CASE WHEN transferred THEN talk_ms / 2 ELSE talk_ms END) * interval '1 millisecond' AS left_at FROM g WHERE fate = 'answered'
        UNION ALL
        SELECT interaction_id, c, n, r6, client_id, number_id, ${agentSql("(n + 7)")}, started_at + (wait_ms + talk_ms / 2 + wait2_ms) * interval '1 millisecond',
          started_at + (wait_ms + talk_ms + wait2_ms) * interval '1 millisecond' FROM g WHERE transferred AND r8 < 0.9),
        w AS (SELECT *, n % 50 = 0 AS untimed, CASE WHEN r6 < 0.2 THEN 30000 ELSE 0 END AS hold,
          CASE WHEN n % 20 = 0 THEN 300000 ELSE round(20000 + r6 * 100000) END::bigint AS wrap FROM seg)
      SELECT interaction_id, $1::text AS tenant_id, client_id, number_id, user_id, CASE WHEN untimed THEN NULL ELSE joined_at END AS joined_at, joined_at AS at,
        left_at, date_bin('15 minutes', left_at, TIMESTAMPTZ '2000-01-01Z') AS slot_start,
        CASE WHEN untimed THEN NULL ELSE GREATEST(0, (extract(epoch FROM left_at - joined_at) * 1000)::bigint - hold) END AS talk_ms,
        CASE WHEN untimed THEN NULL ELSE LEAST(hold, (extract(epoch FROM left_at - joined_at) * 1000)::bigint) END AS hold_ms,
        CASE WHEN left_at + wrap * interval '1 millisecond' <= $2::timestamptz THEN wrap END AS wrap_ms,
        CASE WHEN left_at + wrap * interval '1 millisecond' <= $2::timestamptz THEN date_bin('15 minutes', left_at + wrap * interval '1 millisecond', TIMESTAMPTZ '2000-01-01Z') END AS wrap_slot,
        left_at + wrap * interval '1 millisecond' <= $2::timestamptz AND n % 20 = 0 AS wrap_inferred
      FROM w`, [tenantId, now, p.scale.agents]);
    await tx.unsafe(`CREATE TEMP TABLE gl ON COMMIT DROP AS SELECT gw.item_id, gw.interaction_id, gw.tenant_id, gw.client_id, gw.number_id,
        'usr_ld_' || substr(gw.client_id, 8) || '_' || lpad((abs(hashtext(gw.item_id)) % $1::int + 1)::text, 3, '0') || 'xxxx' AS user_id, gw.done_slot AS slot_start
      FROM gw WHERE gw.done_slot IS NOT NULL`, [p.scale.agents]);
    if (p.facts) {
      await tx.unsafe(`INSERT INTO report_agent_facts (interaction_id, user_id, tenant_id, client_id, number_id, direction, connected, segments, at, joined_at,
        left_at, slot_start, talk_ms, hold_ms, wrap_ms, wrap_slot, wrap_inferred, outcome)
        SELECT interaction_id, user_id, tenant_id, client_id, number_id, 'inbound', true, 1, at, joined_at, left_at, slot_start, talk_ms, hold_ms, wrap_ms,
          wrap_slot, wrap_inferred, 'resolved' FROM ga`);
      await tx.unsafe(`INSERT INTO report_cleared_facts (item_id, interaction_id, tenant_id, client_id, number_id, user_id, kind, slot_start)
        SELECT item_id, interaction_id, tenant_id, client_id, number_id, user_id, 'worklist', slot_start FROM gl`);
      await tx.unsafe(`INSERT INTO report_visit_facts (visit_id, interaction_id, tenant_id, client_id, queue_id, number_id, cause, slot_start, entered_slot,
        exit_reason, wait_ms, completeness, sl_threshold_s, short_s, class, sl_met) SELECT visit_id, interaction_id, tenant_id, client_id, queue_id, number_id, cause, slot_start, entered_slot,
        exit_reason, wait_ms, completeness, sl_threshold_s, short_s, class, sl_met FROM gv`);
      await tx.unsafe(`INSERT INTO report_contact_facts (interaction_id, tenant_id, client_id, number_id, start_slot, out_of_hours, close_slot, outcome, end_cause,
        number_class, first_queue_id, served, e2e_wait_ms, e2e_completeness) SELECT interaction_id, tenant_id, client_id, number_id, start_slot, out_of_hours,
        close_slot, outcome, end_cause, number_class, first_queue_id, served, e2e_wait_ms, e2e_completeness FROM gc`);
      await tx.unsafe(`INSERT INTO report_worklist_facts (item_id, interaction_id, tenant_id, client_id, number_id, kind, created_slot, done_slot, clear_ms)
        SELECT item_id, interaction_id, tenant_id, client_id, number_id, kind, created_slot, done_slot, clear_ms FROM gw`);
    }
    // The buckets: lib/reports/project.ts bucketsOf, in SQL. A slot near midnight takes rows from two days' batches: sums add, maxima take the greater.
    const upsert = (table: string, keys: string[]) => {
      const r = project.ROLLUPS.find(x => x.table === table)!;
      return `ON CONFLICT (${keys.join(", ")}) DO UPDATE SET ${[...r.sums.map(c => `${c} = report_${table}_buckets.${c} + EXCLUDED.${c}`),
        ...r.maxes.map(c => `${c} = GREATEST(report_${table}_buckets.${c}, EXCLUDED.${c})`)].join(", ")}`;
    };
    await tx.unsafe(`INSERT INTO report_visit_buckets SELECT tenant_id, client_id, queue_id, number_id, slot_start, sl_threshold_s, short_s,
        count(*), count(*) FILTER (WHERE class = 'answered'), count(*) FILTER (WHERE sl_met), count(*) FILTER (WHERE class = 'abandoned'),
        count(*) FILTER (WHERE class = 'short'), count(*) FILTER (WHERE class = 'unserved' AND exit_reason = 'timed-out'),
        count(*) FILTER (WHERE class = 'unserved' AND exit_reason = 'rejected-empty'),
        count(*) FILTER (WHERE class = 'unserved' AND exit_reason NOT IN ('timed-out', 'rejected-empty')), count(*) FILTER (WHERE class = 'failure'),
        COALESCE(sum(wait_ms) FILTER (WHERE class = 'answered'), 0), count(wait_ms) FILTER (WHERE class = 'answered'),
        count(*) FILTER (WHERE class = 'answered' AND completeness = 'bounded'), count(*) FILTER (WHERE class = 'answered' AND NOT sl_met AND completeness <> 'observed'),
        COALESCE(sum(wait_ms) FILTER (WHERE class = 'abandoned'), 0), count(wait_ms) FILTER (WHERE class = 'abandoned'),
        count(*) FILTER (WHERE class = 'abandoned' AND completeness = 'bounded'), count(*) FILTER (WHERE class = 'abandoned' AND completeness <> 'observed'),
        max(wait_ms) FILTER (WHERE completeness = 'observed'), max(wait_ms) FILTER (WHERE completeness = 'bounded'),
        count(*) FILTER (WHERE completeness = 'bounded'), count(*) FILTER (WHERE completeness = 'unknown')
      FROM gv GROUP BY tenant_id, client_id, queue_id, number_id, slot_start, sl_threshold_s, short_s
      ${upsert("visit", ["client_id", "queue_id", "number_id", "slot_start", "sl_threshold_s", "short_s"])}`);
    await tx.unsafe(`INSERT INTO report_arrival_buckets SELECT tenant_id, client_id, number_id, start_slot, count(*), count(*) FILTER (WHERE out_of_hours)
      FROM gc GROUP BY 1, 2, 3, 4 ${upsert("arrival", ["client_id", "number_id", "slot_start"])}`);
    await tx.unsafe(`INSERT INTO report_contact_buckets SELECT tenant_id, client_id, number_id, close_slot, outcome, end_cause, number_class, count(*)
      FROM gc GROUP BY 1, 2, 3, 4, 5, 6, 7 ${upsert("contact", ["client_id", "number_id", "slot_start", "outcome", "end_cause", "number_class"])}`);
    await tx.unsafe(`INSERT INTO report_first_contact_buckets SELECT tenant_id, client_id, first_queue_id, number_id, close_slot, count(*), count(*) FILTER (WHERE served),
        COALESCE(sum(e2e_wait_ms) FILTER (WHERE served), 0), count(e2e_wait_ms) FILTER (WHERE served), count(*) FILTER (WHERE served AND e2e_completeness = 'bounded'),
        count(*) FILTER (WHERE e2e_completeness = 'unknown')
      FROM gc WHERE first_queue_id IS NOT NULL GROUP BY 1, 2, 3, 4, 5 ${upsert("first_contact", ["client_id", "queue_id", "number_id", "slot_start"])}`);
    await tx.unsafe(`INSERT INTO report_worklist_buckets SELECT tenant_id, client_id, number_id, slot, sum(created), sum(done), sum(clear), max(clear_max) FROM (
        SELECT tenant_id, client_id, number_id, created_slot AS slot, 1 AS created, 0 AS done, 0::bigint AS clear, NULL::bigint AS clear_max FROM gw
        UNION ALL SELECT tenant_id, client_id, number_id, done_slot, 0, 1, clear_ms, clear_ms FROM gw WHERE done_slot IS NOT NULL) x
      GROUP BY 1, 2, 3, 4 ${upsert("worklist", ["client_id", "number_id", "slot_start"])}`);
    // Stage 4c: lib/reports/agents.ts agentBucketsOf, in SQL — calls where she left, wraps where they ended, items where they were cleared.
    await tx.unsafe(`INSERT INTO report_agent_buckets SELECT min(tenant_id), client_id, user_id, number_id, slot, sum(calls), sum(segments), sum(talk), sum(talk_n),
        sum(unknown_n), sum(hold), sum(wrap), sum(wrap_n), sum(inferred), sum(cleared) FROM (
        SELECT tenant_id, client_id, user_id, number_id, slot_start AS slot, 1 AS calls, 1 AS segments, COALESCE(talk_ms, 0) AS talk, (talk_ms IS NOT NULL)::int AS talk_n,
          (talk_ms IS NULL)::int AS unknown_n, COALESCE(hold_ms, 0) AS hold, 0::bigint AS wrap, 0 AS wrap_n, 0 AS inferred, 0 AS cleared FROM ga
        UNION ALL SELECT tenant_id, client_id, user_id, number_id, wrap_slot, 0, 0, 0, 0, 0, 0, wrap_ms, 1, wrap_inferred::int, 0 FROM ga WHERE wrap_slot IS NOT NULL
        UNION ALL SELECT tenant_id, client_id, user_id, number_id, slot_start, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1 FROM gl) x
      GROUP BY client_id, user_id, number_id, slot ${upsert("agent", ["client_id", "user_id", "number_id", "slot_start"])}`);
    // Stage 10 P2: outbound — `OUTBOUND_PER_AGENT` dials an agent a day, 08:00–17:00 local, a third each on two campaigns and none;
    // 1 % never executed, 1 % unknown placement; of the dialled 35 % answered (60 % of those by a person — Interested, Not
    // interested or Call back later — the rest a machine, Left voicemail; 5 % not wrapped up), 15 % busy, 38 % no answer, 3 %
    // invalid, 5 % failed (1 in 5 a network failure), 2 % hung up while ringing, 2 % ringing still. Talk 30–400 s, 1 in 50
    // untimed; 1 in 5 held 20 s. As lib/reports/outbound.ts derives them; the buckets are its attemptBucketsOf in SQL.
    await tx.unsafe(`CREATE TEMP TABLE go ON COMMIT DROP AS
      WITH base AS (SELECT c, a, k, random() r0, random() r1, random() r2, random() r3, random() r4
          FROM generate_series(1, $2::int) c, generate_series(1, $3::int) a, generate_series(1, $4::int) k),
        t AS (SELECT *, $1::timestamptz + ((28800 + r0 * 32400) * 1000)::bigint * interval '1 millisecond' AS dialled_at,
          CASE WHEN r1 < 0.01 THEN 'never-executed' WHEN r1 < 0.02 THEN 'unknown' ELSE 'placed' END AS placement FROM base),
        r AS (SELECT *, CASE WHEN placement = 'never-executed' THEN 'not-placed' WHEN r2 < 0.35 THEN 'answered' WHEN r2 < 0.50 THEN 'busy' WHEN r2 < 0.88 THEN 'no-answer'
            WHEN r2 < 0.91 THEN 'invalid-number' WHEN r2 < 0.95 THEN 'failed' WHEN r2 < 0.96 THEN 'network-failure' WHEN r2 < 0.98 THEN 'cancelled-by-us' ELSE NULL END AS result
          FROM t),
        o AS (SELECT *, placement IN ('placed', 'unknown') AND COALESCE(result = 'answered', false) AS conn FROM r)
      SELECT 'att_ld_' || $5 || '_' || c || '_' || a || '_' || k AS attempt_id, 'int_ldo_' || $5 || '_' || c || '_' || a || '_' || k AS interaction_id,
        $6::text AS tenant_id, 'cli_ld_' || lpad(c::text, 2, '0') AS client_id, 'usr_ld_' || lpad(c::text, 2, '0') || '_' || lpad(a::text, 3, '0') || 'xxxx' AS user_id,
        CASE k % 3 WHEN 0 THEN '' ELSE 'cmp_ld_' || lpad(c::text, 2, '0') || '_' || (k % 3) END AS campaign_id, '' AS list_id,
        'num_ld_' || lpad(c::text, 2, '0') || '_1' AS number_id, date_bin('15 minutes', dialled_at, TIMESTAMPTZ '2000-01-01Z') AS slot_start, dialled_at,
        placement, result, placement IN ('placed', 'unknown') AS dialled, placement = 'never-executed' AS not_dialled, conn AS connected,
        conn AND r3 < 0.6 AND r4 >= 0.05 AS contact,
        CASE WHEN conn AND k % 50 <> 0 THEN round((30 + r4 * 370) * 1000)::bigint END AS talk_ms,
        CASE WHEN conn AND k % 50 <> 0 THEN (CASE WHEN k % 5 = 0 THEN 20000 ELSE 0 END)::bigint END AS hold_ms,
        CASE WHEN conn AND r4 >= 0.05 THEN CASE WHEN r3 < 0.2 THEN 'interested' WHEN r3 < 0.4 THEN 'not_interested' WHEN r3 < 0.6 THEN 'call_back_later'
          ELSE 'left_voicemail' END END AS disposition,
        CASE WHEN NOT conn THEN '' WHEN r4 < 0.05 THEN '~' WHEN r3 < 0.2 THEN 'Interested' WHEN r3 < 0.4 THEN 'Not interested'
          WHEN r3 < 0.6 THEN 'Call back later' ELSE 'Left voicemail' END AS outcome,
        CASE WHEN placement = 'never-executed' THEN 'rate_unavailable' END AS refusal
      FROM o`, [p.dayStart, p.scale.clients, p.scale.agents, OUTBOUND_PER_AGENT, p.date, tenantId]);
    await tx.unsafe(`DELETE FROM go WHERE dialled_at >= $1::timestamptz`, [now]);
    if (p.facts) await tx.unsafe(`INSERT INTO report_attempt_facts (attempt_id, interaction_id, tenant_id, client_id, user_id, campaign_id, list_id, number_id,
        slot_start, placement, result, dialled, not_dialled, connected, contact, talk_ms, hold_ms, disposition, outcome, refusal)
      SELECT attempt_id, interaction_id, tenant_id, client_id, user_id, campaign_id, list_id, number_id, slot_start, placement, result, dialled, not_dialled,
        connected, contact, talk_ms, hold_ms, disposition, outcome, refusal FROM go`);
    await tx.unsafe(`INSERT INTO report_attempt_buckets SELECT min(tenant_id), client_id, user_id, campaign_id, outcome, slot_start, count(*) FILTER (WHERE dialled),
        count(*) FILTER (WHERE dialled AND placement = 'unknown'), count(*) FILTER (WHERE not_dialled), count(*) FILTER (WHERE connected), count(*) FILTER (WHERE contact),
        COALESCE(sum(talk_ms) FILTER (WHERE connected), 0), count(*) FILTER (WHERE connected AND talk_ms IS NOT NULL), count(*) FILTER (WHERE connected AND talk_ms IS NULL),
        COALESCE(sum(talk_ms) FILTER (WHERE contact), 0), count(*) FILTER (WHERE contact AND talk_ms IS NOT NULL), COALESCE(sum(hold_ms) FILTER (WHERE connected), 0),
        count(*) FILTER (WHERE dialled AND result = 'busy'), count(*) FILTER (WHERE dialled AND result = 'no-answer'),
        count(*) FILTER (WHERE dialled AND result = 'invalid-number'), count(*) FILTER (WHERE dialled AND result IN ('failed', 'network-failure', 'not-placed')),
        count(*) FILTER (WHERE dialled AND result = 'cancelled-by-us'), count(*) FILTER (WHERE dialled AND result IS NULL)
      FROM go WHERE dialled OR not_dialled GROUP BY client_id, user_id, campaign_id, outcome, slot_start
      ${upsert("attempt", ["client_id", "user_id", "campaign_id", "outcome", "slot_start"])}`);
  }

  /** The synthetic fold must be the projector's: sampled slots recomputed by the real code come back unchanged; every current day equals its slots. */
  async function verifySeed(factsDays: number) {
    // Slots well inside the facts window: a slot at its edge also counts worklist items cleared there but created before it, whose facts were not kept.
    const sample = await sql<{ client_id: string; slot_start: Date }[]>`SELECT * FROM (SELECT DISTINCT client_id, slot_start FROM report_visit_facts
      WHERE client_id LIKE 'cli_ld_%' AND slot_start < now() - interval '1 day' AND slot_start > now() - ${factsDays - 3} * interval '1 day') s
      ORDER BY random() LIMIT 60`;
    for (const s of sample) await sql`UPDATE report_slots SET stale = true, stale_since = computed_at WHERE client_id = ${s.client_id} AND slot_start = ${s.slot_start}`;
    const r = await project.rebucketStale(undefined, 1000);
    const bumped = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM report_slots WHERE version <> 1 AND client_id LIKE 'cli_ld_%'`;
    let drift = 0;
    const days = await sql<{ client_id: string; day_start: Date; day_end: Date }[]>`SELECT client_id, day_start, day_end FROM report_days
      WHERE NOT stale AND client_id LIKE 'cli_ld_%' ORDER BY random() LIMIT 25`;
    for (const d of days) for (const t of project.ROLLUPS) {
      const cols = [...t.keys, ...t.sums, ...t.maxes];
      const day = `SELECT ${cols.join(", ")} FROM report_${t.table}_days WHERE client_id = $1 AND day_start = $2`;
      const slots = `SELECT ${t.keys.join(", ")}, ${[...t.sums.map(c => `sum(${c})`), ...t.maxes.map(c => `max(${c})`)].join(", ")} FROM report_${t.from ?? t.table}_buckets
        WHERE client_id = $1 AND slot_start >= $2 AND slot_start < $3 GROUP BY ${t.keys.join(", ")}`;
      drift += (await sql.unsafe(`(${day}) EXCEPT ALL (${slots})`, [d.client_id, d.day_start, d.day_end])).length
        + (await sql.unsafe(`(${slots}) EXCEPT ALL (${day})`, [d.client_id, d.day_start, d.day_end])).length;
    }
    log("seed.verify", { slotsRecomputed: r.computed, slotsChangedByRealProjector: bumped[0].n, daysChecked: days.length, dayRollupDriftRows: drift });
    if (bumped[0].n || drift || r.failed) throw new Error("synthetic buckets differ from the projector's fold");
  }

  async function measure() {
    let runs = Number(opt.runs);
    const { reportQuery } = await import("@/lib/reports/request");
    const { json } = await import("@/lib/admin/http");
    const { logAccess } = await import("@/lib/admin/access-log");
    const outboundRead = await import("@/lib/reports/outbound-read");
    const [admin] = await sql<{ id: string }[]>`SELECT id FROM users WHERE role = 'admin' ORDER BY created_at LIMIT 1`;
    if (!admin) throw new Error("needs a manager user (restore a copy of a real Cape database first)");
    const viewer = { id: admin.id, role: "admin" } as never;
    const clients = await read.reportClients({ id: "load" });
    const queries = { today: "range=today", week: "range=week", year: `range=custom&from=${zoneLib.addDays(today, -364)}&to=${today}` };
    const windows = {
      today: zoneLib.reportWindow({ range: "today" }, Date.now(), zone),
      week: zoneLib.reportWindow({ range: "week" }, Date.now(), zone),
      year: zoneLib.reportWindow({ range: "custom", from: zoneLib.addDays(today, -364), to: today }, Date.now(), zone),
    };
    // `/api/reports` as its GET runs it once the session check has passed (app/api/reports/route.ts: requireRole, then
    // this): the query and window, the read, the access-log check (and its row when the view is new), the JSON body.
    const route = async (query: string) => {
      const req = new Request(`https://reports-load.invalid/api/reports?${query}`);
      const q = await reportQuery(req, viewer, read.scopeIds);
      if (q instanceof Response) throw new Error(`refused: ${q.status} ${await q.text()}`);
      // Stage 10: the route reads the outbound section beside the rest over a week or less; over more, the report says
      // `outbound: null` and `section=outbound` reads it alone (app/api/reports/route.ts).
      const report = q.section === "outbound" ? { outbound: await outboundRead.readOutbound(q), totals: { entered: 0 } }
        : q.window.days.length > outboundRead.OUTBOUND_INLINE_DAYS ? { ...await read.readReport(q), outbound: null }
        : await Promise.all([read.readReport(q), outboundRead.readOutbound(q)]).then(([base, outbound]) => ({ ...base, outbound }));
      const subject = `report:${q.window.from}..${q.window.to}`;
      const [last] = await sql<{ subject: string }[]>`SELECT subject FROM access_log WHERE user_id = ${admin.id} AND action = 'report.view' ORDER BY id DESC LIMIT 1`;
      if (last?.subject !== subject) await logAccess(db, { userId: admin.id, action: "report.view", subject, req, detail: { range: q.window.range } });
      return { body: await json(report).text(), entered: report.totals.entered };
    };
    const time = async (f: () => Promise<{ entered: number; bytes?: number }>) => {
      const first = performance.now(); await f(); const firstMs = ms(first);
      for (let i = 0; i < 2; i++) await f();
      const xs: number[] = [];
      let last: { entered: number; bytes?: number } = { entered: 0 };
      for (let i = 0; i < runs; i++) { const t0 = performance.now(); last = await f(); xs.push(performance.now() - t0); }
      return { ...stats(xs), firstMs, visits: last.entered, ...(last.bytes ? { bodyBytes: last.bytes } : {}) };
    };
    for (const [k, w] of Object.entries(windows)) {
      log(`route.${k}`, { clients: clients.length, days: w.days.length, ...await time(async () => {
        const r = await route(queries[k as keyof typeof queries]); return { entered: r.entered, bytes: r.body.length }; }) });
      log(`read.${k}`, { clients: clients.length, days: w.days.length,
        ...await time(async () => ({ entered: (await read.readReport({ clients, window: w })).totals.entered })) });
    }
    // Stage 10: a year's outbound section through the route, as the screen asks for it after the report.
    log("route.year-outbound", { ...await time(async () => {
      const r = await route(`${queries.year}&section=outbound`); return { entered: r.entered, bytes: r.body.length }; }) });
    // Stage 10 P2: the outbound section's own read over each window (dials as its figure), and a year narrowed to one agent.
    for (const [k, w] of Object.entries(windows))
      log(`read.outbound.${k}`, { clients: clients.length, days: w.days.length,
        ...await time(async () => ({ entered: (await outboundRead.readOutbound({ clients, window: w })).totals.dials })) });
    const [dialler] = await sql<{ user_id: string }[]>`SELECT user_id FROM report_attempt_buckets WHERE client_id LIKE 'cli_ld_%' LIMIT 1`;
    if (dialler) log("read.outbound.year-agent", { ...await time(async () => ({ entered: (await outboundRead.readOutbound({ clients, window: windows.year,
      userId: dialler.user_id })).totals.dials })) });
    // Stage 4c: a year narrowed to one line — the agents table then reads that line's client's agent days by line.
    const [line] = await sql<{ id: string }[]>`SELECT id FROM numbers WHERE client_id LIKE 'cli_ld_%' ORDER BY id LIMIT 1`;
    if (line) log("route.year-line", { line: line.id, ...await time(async () => {
      const r = await route(`${queries.year}&line=${line.id}`); return { entered: r.entered, bytes: r.body.length }; }) });
    // Stage 4c: "my today" (GET /api/agent/today after its projector wait) for the agent with the most calls today.
    const { agentToday } = await import("@/lib/agent/today");
    const [busiest] = await sql<{ user_id: string; calls: number }[]>`SELECT user_id, sum(calls)::int AS calls FROM report_agent_buckets
      WHERE slot_start >= ${new Date(windows.today.start).toISOString()} GROUP BY 1 ORDER BY 2 DESC LIMIT 1`;
    if (busiest) log("today.busiest-agent", { calls: busiest.calls, ...await time(async () => ({ entered: (await agentToday(busiest.user_id)).totals.calls })) });
    const [agentsInYear] = await sql<{ n: number }[]>`SELECT count(DISTINCT user_id)::int AS n FROM report_agent_days`;
    log("agents", { agentsWithFigures: agentsInYear.n });
    // The same year from slots alone — every day stale, as after a zone change or before the first rollup — then the real
    // projector rolls them all up again: what the rollup saves, and what the worst case costs.
    await sql`UPDATE report_days SET stale = true WHERE NOT stale`;
    const all = runs;
    try { runs = Number(opt["slot-runs"]); log("read.year-from-slots", { ...await time(async () => ({ entered: (await read.readReport({ clients, window: windows.year })).totals.entered })) }); }
    finally {
      runs = all;
      const t0 = performance.now();
      let rolled = 0;
      for (;;) { const r = await project.rollupDays(undefined, 1000); rolled += r.rolled; if (!r.rolled) break; }
      log("rollup.all-days", { rolled, ms: ms(t0) });
    }
    // One query of each read, as the read sends it: the per-line visit sums over the window.
    for (const [k, w] of Object.entries(windows)) {
      const plan = await db.execute<{ "QUERY PLAN": string }>(dsql`EXPLAIN (ANALYZE, BUFFERS) SELECT number_id, ${read.VISIT_SUMS}
        FROM ${read.daysOrSlots("visit", read.VISIT_COLUMNS, clients, w)} GROUP BY 1`);
      const text = [...plan].map(r => r["QUERY PLAN"]).join("\n");
      console.log(text);
      log(`read.${k}.explain`, { plan: text, seqScans: (text.match(/Seq Scan on \w+/g) ?? []), indexScans: [...new Set(text.match(/Index (Only )?Scan using \w+/g) ?? [])] });
    }
  }

  /** The columns of a table, with each timestamp moved, each id given the clone's suffix and the scope re-pointed. */
  async function cloneColumns(table: string, ref: { suffix: string; shift: string; client: string; number: string; queue: string }, override: Record<string, string> = {}) {
    const cols = await sql<{ column_name: string; data_type: string }[]>`SELECT column_name, data_type FROM information_schema.columns
      WHERE table_name = ${table} AND table_schema = 'public' ORDER BY ordinal_position`;
    const out = cols.filter(c => !(table === "call_events" && c.column_name === "log_position")).map(c => {
      const n = c.column_name;
      if (override[n]) return [n, override[n]];
      if (n === "id" || n === "interaction_id") return [n, `t.${n} || ${ref.suffix}`];
      if (n === "client_id") return [n, ref.client];
      if (n === "number_id") return [n, ref.number];
      if (n === "queue_id") return [n, ref.queue];
      if (c.data_type === "timestamp with time zone") return [n, `t.${n} + ${ref.shift} * interval '1 millisecond'`];
      return [n, `t.${n}`];
    });
    return { names: out.map(c => c[0]).join(", "), exprs: out.map(c => c[1]).join(", ") };
  }
  const BASE_TABLES = ["interactions", "legs", "queue_visits", "caller_numbers", "worklist_items"] as const;
  const keyOf = (t: string) => t === "interactions" ? "id" : "interaction_id";
  async function templates() {
    const rows = await sql<{ id: string; first: number; events: string[]; offsets: number[] }[]>`
      SELECT i.id, extract(epoch FROM min(e.recorded_at)) * 1000 AS first, array_agg(e.log_position::text ORDER BY e.log_position) AS events,
        array_agg(round(extract(epoch FROM e.recorded_at - (SELECT min(x.recorded_at) FROM call_events x WHERE x.interaction_id = i.id)) * 1000)::float8 ORDER BY e.log_position) AS offsets
      FROM interactions i JOIN call_events e ON e.interaction_id = i.id
      WHERE i.direction = 'inbound' AND i.state = 'closed' AND i.client_id NOT LIKE 'cli_ld_%'
        AND EXISTS (SELECT 1 FROM queue_visits v WHERE v.interaction_id = i.id) AND EXISTS (SELECT 1 FROM caller_numbers c WHERE c.interaction_id = i.id)
      GROUP BY i.id HAVING max(e.recorded_at) - min(e.recorded_at) < interval '10 minutes'`;
    if (rows.length < 20) throw new Error(`needs real calls to clone (found ${rows.length}): restore a copy of a real Cape database first`);
    return rows.map(r => ({ id: r.id, first: Number(r.first), events: r.events, offsets: r.offsets.map(Number) }));
  }
  /** Prepared clone statements: base rows of one call, and a batch of its events (`unnest` of template positions, suffixes, shifts, scopes). */
  async function cloner(hot?: { e164: string; key: Buffer }) {
    // Named placeholders, numbered per statement: Postgres cannot type a parameter a statement never uses.
    const P = { suffix: "{suffix}::text", shift: "{shift}::float8", client: "{client}::text", number: "{number}::text", queue: "{queue}::text" };
    const base = await Promise.all(BASE_TABLES.map(async table => {
      const c = await cloneColumns(table, P, table === "caller_numbers" && hot ? { e164: "{e164}::text", number_key: "{key}::bytea" } : {});
      const names: string[] = [];
      const text = `INSERT INTO ${table} (${c.names}) SELECT ${c.exprs} FROM ${table} t WHERE t.${keyOf(table)} = {template}::text`
        .replace(/\{(\w+)\}/g, (_, n: string) => { if (!names.includes(n)) names.push(n); return `$${names.indexOf(n) + 1}`; });
      return { text, names };
    }));
    const ev = await cloneColumns("call_events", { suffix: "s.suffix", shift: "s.shift", client: "s.client", number: "NULL", queue: "NULL" });
    const events = `INSERT INTO call_events (${ev.names}) SELECT ${ev.exprs} FROM unnest($1::bigint[], $2::text[], $3::float8[], $4::text[]) WITH ORDINALITY
      s(pos, suffix, shift, client, ord) JOIN call_events t ON t.log_position = s.pos ORDER BY s.ord`;
    return {
      async call(templateId: string, suffix: string, shift: number, scope: { client: string; number: string; queue: string }) {
        const values: Record<string, unknown> = { template: templateId, suffix, shift, ...scope, e164: hot?.e164, key: hot?.key };
        for (const q of base) await sql.unsafe(q.text, q.names.map(n => values[n]) as never[]);
      },
      async events(batch: { pos: string; suffix: string; shift: number; client: string }[]) {
        if (batch.length) await sql.unsafe(events, [batch.map(b => b.pos), batch.map(b => b.suffix), batch.map(b => b.shift), batch.map(b => b.client)] as never[]);
      },
    };
  }
  async function scopes() {
    const rows = await sql<{ client: string; number: string; queue: string }[]>`SELECT n.client_id AS client, n.id AS number,
      replace(n.id, 'num_', 'que_') AS queue FROM numbers n WHERE n.client_id LIKE 'cli_ld_%' ORDER BY n.id`;
    if (!rows.length) throw new Error("seed first");
    return rows;
  }

  async function projector() {
    const rate = Number(opt.rate), seconds = Number(opt.seconds), burst = Number(opt.burst);
    const tpl = await templates(), all = await scopes(), clone = await cloner();
    const run = Date.now().toString(36);
    // Catch up first: the projector starts this stage with nothing to do.
    await project.projectReports({ maxRounds: 1000 });
    if (burst > 0) {
      // Capacity: `burst` events' worth of calls written at once, then one projector drain, timed.
      const t0 = performance.now();
      let events = 0, n = 0;
      while (events < burst) {
        const t = tpl[n % tpl.length], s = all[n % all.length], suffix = `_b${n}_${run}`, shift = Date.now() - t.first;
        await clone.call(t.id, suffix, shift, s);
        await clone.events(t.events.map(pos => ({ pos, suffix, shift, client: s.client })));
        events += t.events.length; n++;
      }
      const written = ms(t0), t1 = performance.now();
      const pass = await project.projectReports({ maxRounds: 10_000 });
      const drain = ms(t1);
      log("projector.burst", { calls: n, events, writeMs: written, drainMs: drain, eventsPerSecond: Math.round(events / (drain / 1000)), pass });
    }
    // Steady state: each call's events arrive at their own offsets in the original call, and a new call starts whenever the
    // events due in the next 10 s fall short of `rate` a second — so the rate holds whatever the calls' lengths.
    const queue: { due: number; pos: string; suffix: string; shift: number; client: string }[] = [];
    const t0 = Date.now(), ahead = 10_000;
    let started = 0, written = 0, stop = false;
    const writtenAt: { t: number; n: number }[] = [];
    const producer = (async () => {
      while (!stop) {
        const now = Date.now();
        if (now - t0 >= seconds * 1000) break;
        for (let k = 0; k < 10 && queue.filter(e => e.due < now + ahead).length < rate * ahead / 1000; k++) {
          const t = tpl[started % tpl.length], s = all[(started * 7) % all.length], suffix = `_p${started}_${run}`, shift = now - t.first;
          await clone.call(t.id, suffix, shift, s);
          t.events.forEach((pos, i) => queue.push({ due: now + t.offsets[i], pos, suffix, shift, client: s.client }));
          started++;
        }
        queue.sort((a, b) => a.due - b.due);
        const due = [];
        while (queue.length && queue[0].due <= Date.now()) due.push(queue.shift()!);
        await clone.events(due);
        written += due.length;
        writtenAt.push({ t: Date.now() - t0, n: written });
        await new Promise(r => setTimeout(r, 100));
      }
    })();
    // Lag is read just before each pass — how old the oldest unprojected fact is at the worst moment — and backlog after it.
    const samples: { t: number; passMs: number; lagMs: number; backlog: number; derived: number; computed: number; rolled: number }[] = [];
    let drainedAt: number | null = null;
    for (;;) {
      const before = await project.projectorState();
      const p0 = performance.now();
      const pass = await project.projectReports();
      const passMs = ms(p0);
      const st = await project.projectorState();
      samples.push({ t: Date.now() - t0, passMs, lagMs: before.lagMs, backlog: st.head - st.through + st.dirty, derived: pass.derived, computed: pass.computed, rolled: pass.rolled });
      const producing = Date.now() - t0 < seconds * 1000;
      if (!producing) {
        stop = true;
        if (st.lagMs === 0 && st.dirty === 0 && st.head === st.through) { drainedAt = Date.now() - t0; break; }
        if (Date.now() - t0 > (seconds + 300) * 1000) break;
      }
      await new Promise(r => setTimeout(r, Math.max(0, 2000 - passMs)));
    }
    await producer;
    const during = samples.filter(s => s.t < seconds * 1000 && s.t > 30_000); // after the first half-minute's ramp
    const rated = writtenAt.filter(w => w.t > 30_000 && w.t < seconds * 1000);
    const measuredRate = rated.length > 1 ? (rated[rated.length - 1].n - rated[0].n) / ((rated[rated.length - 1].t - rated[0].t) / 1000) : null;
    log("projector.steady", { targetRate: rate, seconds, callsStarted: started, eventsWritten: written,
      eventsPerSecondAfterRamp: measuredRate === null ? null : Math.round(measuredRate * 10) / 10,
      passes: samples.length, passMs: stats(during.map(s => s.passMs)), lagMs: stats(during.map(s => s.lagMs)), backlog: stats(during.map(s => s.backlog)),
      drainedAfterStopMs: drainedAt === null ? null : drainedAt - seconds * 1000, unwrittenEvents: queue.length });
    if (opt.out) appendFileSync(opt.out.replace(/\.jsonl?$/, "") + ".projector-samples.json", JSON.stringify(samples) + "\n");
  }

  async function history() {
    const { numberKey } = await import("@/lib/calls/number-key");
    const { callerHistory } = await import("@/lib/calls/caller-history");
    const calls = Number(opt.calls), background = Number(opt.background), runs = Number(opt.runs);
    const tpl = await templates(), [scope] = await scopes();
    const e164 = "+27825550500", key = numberKey(process.env.APP_SECRET!, tenantId!, e164);
    const run = Date.now().toString(36);
    const t0 = performance.now();
    const [{ n: have }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM caller_numbers WHERE number_key = ${key}`;
    if (have < calls) {
      const clone = await cloner({ e164, key });
      for (let i = have; i < calls; i++) {
        const t = tpl[i % tpl.length], suffix = `_h${i}_${run}`;
        // Spread over the year: call i of 500 lands about every 17 hours.
        const shift = Date.now() - Math.round((i / calls) * 364 * 86_400_000) - t.first;
        await clone.call(t.id, suffix, shift, scope);
        await clone.events(t.events.map(pos => ({ pos, suffix, shift, client: scope.client })));
      }
    }
    const [{ n: bg }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM interactions WHERE id LIKE 'int_bg_%'`;
    for (let from = bg; from < background; from += 250_000) {
      const to = Math.min(background, from + 250_000);
      await sql`WITH i AS (INSERT INTO interactions (id, tenant_id, client_id, direction, state, outcome, started_at, closed_at, number_id)
          SELECT 'int_bg_' || g, ${tenantId}, 'cli_ld_' || lpad((1 + g % c.n)::text, 2, '0'), 'inbound', 'closed', 'handled',
            now() - (g % 31536000) * interval '1 second', now() - (g % 31536000) * interval '1 second' + interval '3 minutes',
            'num_ld_' || lpad((1 + g % c.n)::text, 2, '0') || '_1'
          FROM generate_series(${from + 1}::int, ${to}::int) g, (SELECT count(*)::int AS n FROM clients WHERE id LIKE 'cli_ld_%') c
          RETURNING id, tenant_id, client_id, started_at)
        INSERT INTO caller_numbers (interaction_id, number_class, e164, tenant_id, client_id, started_at, number_key)
        SELECT id, 'presented', '+2782' || lpad((substr(id, 8)::int % 9000000)::text, 7, '0'), tenant_id, client_id, started_at,
          decode(md5(id) || md5(id || 'k'), 'hex') FROM i`;
    }
    await sql`ANALYZE interactions`; await sql`ANALYZE caller_numbers`; await sql`ANALYZE call_events`;
    const seeded = ms(t0);
    const [anchor] = await sql<{ id: string }[]>`SELECT interaction_id AS id FROM caller_numbers WHERE number_key = ${key} ORDER BY started_at DESC LIMIT 1`;
    const [counts] = await sql<{ hot: number; all: number; events: number }[]>`SELECT (SELECT count(*)::int FROM caller_numbers WHERE number_key = ${key}) AS hot,
      (SELECT count(*)::int FROM caller_numbers) AS all, (SELECT count(*)::int FROM call_events) AS events`;
    const agent = { id: "usr_loadagent000000000", role: "member", teamLead: false }, lead = { id: "usr_loadlead0000000000", role: "member", teamLead: true };
    const time = async (f: () => Promise<unknown>) => { for (let i = 0; i < 3; i++) await f(); const xs: number[] = [];
      for (let i = 0; i < runs; i++) { const t = performance.now(); await f(); xs.push(performance.now() - t); } return stats(xs); };
    const offer = await time(() => callerHistory(agent, anchor.id, { limit: 5 }));
    const page = await time(() => callerHistory(lead, anchor.id, { limit: 200, includeAnchor: true }));
    const h = await callerHistory(agent, anchor.id, { limit: 5 });
    log("history", { numberCalls: counts.hot, callerNumbersRows: counts.all, callEventsRows: counts.events, backgroundCalls: background, seedMs: seeded,
      contactsSeen: h?.totals.contacts, offerCardLimit5: offer, callerPageLimit200: page });
  }

  async function sizes() {
    const rows = await sql<{ t: string; bytes: number; rows: number }[]>`SELECT c.relname AS t, pg_total_relation_size(c.oid)::float8 AS bytes,
      c.reltuples::float8 AS rows FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND (c.relname LIKE 'report_%' OR c.relname IN ('interactions', 'caller_numbers', 'call_events', 'queue_visits', 'legs'))
      ORDER BY 2 DESC`;
    const [db] = await sql<{ bytes: number }[]>`SELECT pg_database_size(current_database())::float8 AS bytes`;
    log("sizes", { databaseMB: Math.round(db.bytes / 1e6), tables: Object.fromEntries(rows.map(r => [r.t, { mb: Math.round(r.bytes / 1e5) / 10, rows: r.rows }])) });
  }

  const commands: Record<string, () => Promise<void>> = { seed, measure, projector, history, sizes };
  if (!commands[command]) throw new Error(`usage: reports-load.ts ${Object.keys(commands).join("|")} [options] (see the header)`);
  await commands[command]();
  await sql.end({ timeout: 5 });
}

main().catch(error => { console.error(error); process.exit(1); });
