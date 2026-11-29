import { copyFileSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { numberKey } from "@/lib/calls/number-key";
import { rekeyCallerNumbers } from "@/lib/calls/rekey";
import { dropScratchDatabase } from "@/lib/test/scratch-db";

/**
 * Migration 0023 on a database that already holds calls (plan 02 P0: "backfill
 * on a seeded pre-migration database"). A scratch database of this run's own,
 * migrated to 0022, seeded with the shapes earlier migrations and the engine
 * actually wrote, then taken to the head and read back. Dropped afterwards.
 */
const MIGRATIONS = path.join(__dirname, "migrations");
// Migrations are the owner's (stage 11 P2): when the suite runs as cape_app, the scratch database is made as the owner.
const base = new URL(process.env.CAPE_TEST_OWNER_DATABASE_URL ?? process.env.DATABASE_URL!);
const scratchName = `${base.pathname.slice(1)}_bf0023`;
const scratchUrl = Object.assign(new URL(base), { pathname: `/${scratchName}` }).toString();
const SECRET = "cape-backfill-test-secret-000000000000000";
let admin: postgres.Sql;
let sql: postgres.Sql;

/** The migrations up to and including `last`, in a directory of their own. */
function migrationsUpTo(last: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "cape-0023-"));
  for (const f of readdirSync(MIGRATIONS).filter(f => f.endsWith(".sql") && f <= last)) copyFileSync(path.join(MIGRATIONS, f), path.join(dir, f));
  return dir;
}
/** The deploy's own runner (`scripts/db-migrate.mjs`), loaded at run time: it is plain JS with no types. */
const RUNNER = path.join(__dirname, "..", "..", "packages", "shared", "src", "db", "migrate.mjs");
async function migrate(dir: string) {
  const { runMigrations } = await import(/* @vite-ignore */ RUNNER) as { runMigrations: (sql: postgres.Sql, dir: string) => Promise<void> };
  await runMigrations(postgres(scratchUrl, { max: 1, onnotice: () => {} }), dir);
}

beforeAll(async () => {
  admin = postgres(base.toString(), { max: 1, onnotice: () => {} });
  await admin.unsafe(`DROP DATABASE IF EXISTS ${scratchName} WITH (FORCE)`);
  await admin.unsafe(`CREATE DATABASE ${scratchName}`);
  await migrate(migrationsUpTo("0022_outage_routed_here.sql"));
  sql = postgres(scratchUrl, { max: 1, onnotice: () => {} });
  await seed();
  await migrate(migrationsUpTo("0023_report_facts.sql"));
  await seed0023();
  await migrate(MIGRATIONS);
}, 60_000);
afterAll(async () => {
  await sql?.end();
  if (admin) await dropScratchDatabase(admin, scratchName);
}, 60_000); // a DROP DATABASE on a busy shared server can outlast the 10 s default

let ev = 0;
async function event(interactionId: string, type: string, payload: Record<string, unknown>, causedByObservationId: string | null = null, recordedAt = "2026-10-01T08:00:45Z") {
  await sql`INSERT INTO call_events (id, tenant_id, client_id, interaction_id, type, payload, leader_epoch, caused_by_observation_id, recorded_at)
    VALUES (${`evt_${String(++ev).padStart(16, "0")}`}, 'tnt_bf', 'cli_bf', ${interactionId}, ${type}, ${sql.json(payload as never)}, 1, ${causedByObservationId}, ${recordedAt})`;
}
/** The agent's join, as it reached us (`received_at`, our clock) — the engine may have applied it later. */
async function joined(id: string, interactionId: string, receivedAt: string) {
  await sql`INSERT INTO observations (id, tenant_id, client_id, ownership_state, adapter_connection_id, adapter_connection_generation, receive_ordinal,
      type, received_at, applied_at, timing_quality, clock_quality, interaction_id, completeness, source, raw_payload_ref)
    VALUES (${id}, 'tnt_bf', 'cli_bf', 'attributed', 'acn_bf', 1, ${++ev}, 'member.joined', ${receivedAt}, '2026-10-01T09:30:00Z', 'provider-asserted', 'unknown',
      ${interactionId}, 'observed', 'provider-event', 'raw_bf')`;
}
async function interaction(id: string, startedAt: string, state = "closed") {
  await sql`INSERT INTO interactions (id, tenant_id, client_id, direction, state, started_at, closed_at)
    VALUES (${id}, 'tnt_bf', 'cli_bf', 'inbound', ${state}, ${startedAt}, ${state === "closed" ? startedAt : null})`;
}
async function visit(id: string, interactionId: string, v: { state: string; exitReason?: string; queueId?: string | null }) {
  await sql`INSERT INTO queue_visits (id, tenant_id, client_id, interaction_id, entered_at, max_wait_seconds, max_wait_source, state, exit_reason, next, exited_at, queue_id)
    VALUES (${id}, 'tnt_bf', 'cli_bf', ${interactionId}, '2026-10-01T08:00:00Z', 120, 'queue', ${v.state}, ${v.exitReason ?? null},
      ${v.exitReason ? "disconnect" : null}, ${v.exitReason ? "2026-10-01T08:00:30Z" : null}, ${v.queueId === undefined ? "que_bfmainxxxxxxxxx" : v.queueId})`;
}

/** What a pre-0023 Cape wrote: interactions with the line only in their events, visits with no wait, numbers with no scope. */
async function seed() {
  await sql`INSERT INTO tenants (id, name) VALUES ('tnt_bf', 'Backfill')`;
  await sql`INSERT INTO clients (id, tenant_id, name) VALUES ('cli_bf', 'tnt_bf', 'Backfill client'), ('cli_bf2', 'tnt_bf', 'Other client')`;
  await sql`INSERT INTO numbers (id, e164, tenant_id, client_id, label) VALUES ('num_bf', '+27215550100', 'tnt_bf', 'cli_bf', 'Line'),
    ('num_bf2', '+27215550199', 'tnt_bf', 'cli_bf2', 'Other client line')`;
  await sql`INSERT INTO queues (id, tenant_id, client_id, name, is_default) VALUES ('que_bfmainxxxxxxxxx', 'tnt_bf', 'cli_bf', 'Main queue', true)`;
  // Answered on a callback (observed), answered by a read (no observation: an upper bound), timed out, abandoned, unknown, still waiting.
  for (const [id, exit] of [["int_bfanswerxxxxxxx", "answered"], ["int_bfanswreadxxxxx", "answered"], ["int_bftimeoutxxxxxx", "timed-out"],
    ["int_bfabandonxxxxxx", "abandoned"], ["int_bfunknownxxxxxx", "unknown"]] as const) {
    await interaction(id, "2026-10-01T08:00:00Z");
    await event(id, "inbound.plan_committed", { numberId: "num_bf", treatment: "queue" });
    await visit(`qvs_${id.slice(4)}`, id, { state: "left", exitReason: exit });
  }
  // The join reached us at 3.9 s; the engine applied it at 4.2 s (review 2a I1: the wait is 3.9 s).
  await joined("obs_bfjoinedxxxxxxx", "int_bfanswerxxxxxxx", "2026-10-01T08:00:03.900Z");
  await event("int_bfanswerxxxxxxx", "queue.left", { visitId: "qvs_bfanswerxxxxxxx", exitReason: "answered", waitMs: 4200 }, "obs_bfjoinedxxxxxxx");
  await event("int_bfanswreadxxxxx", "queue.left", { visitId: "qvs_bfanswreadxxxxx", exitReason: "answered", waitMs: 26000 });
  await event("int_bftimeoutxxxxxx", "queue.left", { visitId: "qvs_bftimeoutxxxxxx", exitReason: "timed-out", next: "voicemail", waitMs: 120500 });
  await event("int_bfabandonxxxxxx", "queue.left", { visitId: "qvs_bfabandonxxxxxx", exitReason: "abandoned", next: "disconnect", phase: "queue" }, null, "2026-10-01T08:00:41Z");
  await event("int_bfunknownxxxxxx", "queue.left", { visitId: "qvs_bfunknownxxxxxx", exitReason: "unknown", next: "disconnect" }, null, "2026-10-01T08:00:42Z");
  await interaction("int_bfwaitingxxxxxx", "2026-10-01T09:00:00Z", "live");
  await event("int_bfwaitingxxxxxx", "inbound.plan_committed", { numberId: "num_bf", treatment: "queue" });
  await visit("qvs_bfwaitingxxxxxx", "int_bfwaitingxxxxxx", { state: "waiting" });
  // Before 0012: a visit with no queue takes the client's default queue's thresholds.
  await interaction("int_bfnoqueuexxxxxx", "2026-09-20T08:00:00Z");
  await visit("qvs_bfnoqueuexxxxxx", "int_bfnoqueuexxxxxx", { state: "left", exitReason: "abandoned", queueId: null });
  // An outage voicemail: the line is in its import event.
  await interaction("int_bfoutagexxxxxxx", "2026-10-02T03:00:00Z");
  await event("int_bfoutagexxxxxxx", "voicemail.outage_imported", { numberId: "num_bf", createdInteraction: true });
  // A line the payload names that is another client's: never attributed across clients.
  await interaction("int_bfcrossxxxxxxxx", "2026-10-02T04:00:00Z");
  await event("int_bfcrossxxxxxxxx", "inbound.plan_committed", { numberId: "num_bf2", treatment: "queue" });
  // Caller numbers as 0008 kept them: a class and the plaintext stand-in.
  await sql`INSERT INTO caller_numbers (interaction_id, number_class, e164) VALUES ('int_bfanswerxxxxxxx', 'presented', '+27825550123'),
    ('int_bftimeoutxxxxxx', 'presented', '+27825550123'), ('int_bfoutagexxxxxxx', 'withheld', NULL)`;
}

/** What 0023's engine wrote before the review: an answered wait to the apply, an abandon's exit on the provider's clock. */
async function seed0023() {
  await interaction("int_bf23answerxxxxx", "2026-10-03T08:00:00Z");
  await joined("obs_bf23joinedxxxxx", "int_bf23answerxxxxx", "2026-10-03T08:00:06.500Z");
  await sql`INSERT INTO queue_visits (id, tenant_id, client_id, interaction_id, entered_at, max_wait_seconds, max_wait_source, state, exit_reason, exited_at, queue_id,
      sl_threshold_seconds, short_abandon_seconds, wait_ms, wait_completeness)
    VALUES ('qvs_bf23answerxxxxx', 'tnt_bf', 'cli_bf', 'int_bf23answerxxxxx', '2026-10-03T08:00:00Z', 120, 'queue', 'left', 'answered', '2026-10-03T08:01:10Z',
      'que_bfmainxxxxxxxxx', 20, 5, 70000, 'observed'),
      ('qvs_bf23abandonxxxx', 'tnt_bf', 'cli_bf', 'int_bf23answerxxxxx', '2026-10-03T07:00:00Z', 120, 'queue', 'left', 'abandoned', '2026-10-03T07:00:09Z',
      'que_bfmainxxxxxxxxx', 20, 5, 12345, 'bounded')`;
  await event("int_bf23answerxxxxx", "queue.left", { visitId: "qvs_bf23answerxxxxx", exitReason: "answered", waitMs: 70000, waitCompleteness: "observed" }, "obs_bf23joinedxxxxx");
}

describe("0024 (review 2a I1, I2): visit exits already written move onto our clock, where the stored facts make it exact", () => {
  const exit = async (id: string) => {
    const [r] = await sql<{ exited_at: Date; wait_ms: string | null; wait_completeness: string }[]>`SELECT exited_at, wait_ms, wait_completeness FROM queue_visits WHERE id = ${id}`;
    return [r.exited_at.toISOString(), r.wait_ms === null ? null : Number(r.wait_ms), r.wait_completeness];
  };
  it("an answered visit its join's callback caused runs to when that callback reached us — an engine outage taken out", async () => {
    expect(await exit("qvs_bf23answerxxxxx")).toEqual(["2026-10-03T08:00:06.500Z", 6500, "observed"]);
    expect(await exit("qvs_bfanswerxxxxxxx")).toEqual(["2026-10-01T08:00:03.900Z", 3900, "observed"]);
  });
  it("an answer found without a callback keeps its decision time: bounded", async () => {
    expect(await exit("qvs_bfanswreadxxxxx")).toEqual(["2026-10-01T08:00:30.000Z", 26000, "bounded"]);
  });
  it("a bounded abandon leaves when its hang-up reached us; other abandons and unknown exits when the engine recorded them", async () => {
    expect(await exit("qvs_bf23abandonxxxx")).toEqual(["2026-10-03T07:00:12.345Z", 12345, "bounded"]);
    expect(await exit("qvs_bfabandonxxxxxx")).toEqual(["2026-10-01T08:00:41.000Z", null, "unknown"]);
    expect(await exit("qvs_bfunknownxxxxxx")).toEqual(["2026-10-01T08:00:42.000Z", null, "unknown"]);
    // No queue.left at all (before 0008 recorded one): left as it was.
    expect(await exit("qvs_bfnoqueuexxxxxx")).toEqual(["2026-10-01T08:00:30.000Z", null, "unknown"]);
  });
});

describe("0023 on a database that already holds calls", () => {
  it("puts the line on each interaction from its first plan or outage-import event — never another client's", async () => {
    const rows = await sql<{ id: string; number_id: string | null }[]>`SELECT id, number_id FROM interactions ORDER BY id`;
    expect(Object.fromEntries(rows.map(r => [r.id, r.number_id]))).toEqual({
      int_bfabandonxxxxxx: "num_bf", int_bfanswerxxxxxxx: "num_bf", int_bfanswreadxxxxx: "num_bf", int_bfcrossxxxxxxxx: null, int_bf23answerxxxxx: null,
      int_bfnoqueuexxxxxx: null, int_bfoutagexxxxxxx: "num_bf", int_bftimeoutxxxxxx: "num_bf", int_bfunknownxxxxxx: "num_bf", int_bfwaitingxxxxxx: "num_bf" });
  });

  it("gives every queue T = 20 and S = 5, and stamps them on every visit, a pre-0012 one from its client's default queue", async () => {
    const queues = await sql`SELECT sl_threshold_seconds, short_abandon_seconds FROM queues`;
    expect(queues).toEqual([{ sl_threshold_seconds: 20, short_abandon_seconds: 5 }]);
    const visits = await sql`SELECT DISTINCT sl_threshold_seconds, short_abandon_seconds FROM queue_visits`;
    expect(visits).toEqual([{ sl_threshold_seconds: 20, short_abandon_seconds: 5 }]);
  });

  it("takes waits from queue.left where it carried one, and says `unknown` where it did not", async () => {
    const rows = await sql<{ id: string; wait_ms: string | null; wait_completeness: string | null }[]>`SELECT id, wait_ms, wait_completeness FROM queue_visits WHERE id NOT LIKE 'qvs_bf23%' ORDER BY id`;
    expect(Object.fromEntries(rows.map(r => [r.id, [r.wait_ms === null ? null : Number(r.wait_ms), r.wait_completeness]]))).toEqual({
      // 4200 from the event, then 0024 timed it to the join's receipt (3.9 s).
      qvs_bfanswerxxxxxxx: [3900, "observed"],
      // An answer the engine found without a callback: the join came before it looked.
      qvs_bfanswreadxxxxx: [26000, "bounded"],
      qvs_bftimeoutxxxxxx: [120500, "observed"],
      // Nothing recorded when the hang-up reached us: unknown, never guessed.
      qvs_bfabandonxxxxxx: [null, "unknown"],
      qvs_bfnoqueuexxxxxx: [null, "unknown"],
      qvs_bfunknownxxxxxx: [null, "unknown"],
      qvs_bfwaitingxxxxxx: [null, null],
    });
  });

  it("scopes each caller number to its interaction's tenant, client and start", async () => {
    const rows = await sql`SELECT interaction_id, tenant_id, client_id, started_at, number_class, number_key FROM caller_numbers ORDER BY interaction_id`;
    expect(rows.map(r => [r.interaction_id, r.tenant_id, r.client_id, (r.started_at as Date).toISOString(), r.number_class, r.number_key])).toEqual([
      ["int_bfanswerxxxxxxx", "tnt_bf", "cli_bf", "2026-10-01T08:00:00.000Z", "presented", null],
      ["int_bfoutagexxxxxxx", "tnt_bf", "cli_bf", "2026-10-02T03:00:00.000Z", "withheld", null],
      ["int_bftimeoutxxxxxx", "tnt_bf", "cli_bf", "2026-10-01T08:00:00.000Z", "presented", null],
    ]);
  });

  it("the key needs APP_SECRET, so the re-key pass fills it — and re-keys everything after a rotation", async () => {
    expect(await rekeyCallerNumbers(sql, SECRET, { all: false })).toEqual({ keyed: 2 });
    const keyOf = async () => (await sql<{ k: Buffer | null }[]>`SELECT number_key AS k FROM caller_numbers WHERE interaction_id = 'int_bfanswerxxxxxxx'`)[0].k;
    expect(Buffer.from((await keyOf())!)).toEqual(numberKey(SECRET, "tnt_bf", "+27825550123"));
    expect(await rekeyCallerNumbers(sql, SECRET, { all: false })).toEqual({ keyed: 0 });
    const rotated = SECRET.replace(/0$/, "9");
    expect(await rekeyCallerNumbers(sql, rotated, { all: true })).toEqual({ keyed: 2 });
    expect(Buffer.from((await keyOf())!)).toEqual(numberKey(rotated, "tnt_bf", "+27825550123"));
    expect((await sql`SELECT number_key FROM caller_numbers WHERE number_class = 'withheld'`)[0].number_key).toBeNull();
  });
});
