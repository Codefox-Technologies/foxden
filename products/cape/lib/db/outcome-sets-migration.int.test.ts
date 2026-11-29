import { copyFileSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUILTIN_INBOUND, BUILTIN_OUTBOUND, findOutcome } from "@/lib/campaigns/builtin";
import type { OutcomeSetDefinition } from "@/lib/campaigns/types";
import { dropScratchDatabase } from "@/lib/test/scratch-db";

/**
 * Plan 03 P7, red first: migration 0053 on a database that already holds plan 03 P2's calls — the fixed outcome sets move
 * onto the configurable ones and **no history is lost**. A scratch database of this run's own, migrated to 0052, seeded
 * with what the P2–P6 engine wrote (outbound attempts, wrap-ups in both sets and a correction, an 8a list with leads in
 * every state), then taken to the head and read back. Dropped afterwards.
 */
const MIGRATIONS = path.join(__dirname, "migrations");
// Migrations are the owner's (stage 11 P2): when the suite runs as cape_app, the scratch database is made as the owner.
const base = new URL(process.env.CAPE_TEST_OWNER_DATABASE_URL ?? process.env.DATABASE_URL!);
const scratchName = `${base.pathname.slice(1)}_ocs0053`;
const scratchUrl = Object.assign(new URL(base), { pathname: `/${scratchName}` }).toString();
let admin: postgres.Sql;
let sql: postgres.Sql;

function migrationsUpTo(last: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "cape-0053-"));
  for (const f of readdirSync(MIGRATIONS).filter(f => f.endsWith(".sql") && f <= last)) copyFileSync(path.join(MIGRATIONS, f), path.join(dir, f));
  return dir;
}
const RUNNER = path.join(__dirname, "..", "..", "packages", "shared", "src", "db", "migrate.mjs");
async function migrate(dir: string) {
  const { runMigrations } = await import(/* @vite-ignore */ RUNNER) as { runMigrations: (sql: postgres.Sql, dir: string) => Promise<void> };
  await runMigrations(postgres(scratchUrl, { max: 1, onnotice: () => {} }), dir);
}

beforeAll(async () => {
  admin = postgres(base.toString(), { max: 1, onnotice: () => {} });
  await admin.unsafe(`DROP DATABASE IF EXISTS ${scratchName} WITH (FORCE)`);
  await admin.unsafe(`CREATE DATABASE ${scratchName}`);
  await migrate(migrationsUpTo("0052_ai_summaries.sql"));
  sql = postgres(scratchUrl, { max: 1, onnotice: () => {} });
  await seed();
  await migrate(MIGRATIONS);
}, 90_000);
afterAll(async () => {
  await sql?.end();
  if (admin) await dropScratchDatabase(admin, scratchName);
}, 60_000);

let ev = 0;
async function event(interactionId: string, type: string, payload: Record<string, unknown>, recordedAt: string) {
  await sql`INSERT INTO call_events (id, tenant_id, client_id, interaction_id, type, payload, leader_epoch, recorded_at)
    VALUES (${`evt_${String(++ev).padStart(16, "0")}`}, 'tnt_hs', 'cli_hs', ${interactionId}, ${type}, ${sql.json(payload as never)}, 1, ${recordedAt})`;
}
const OUT = ["int_hsout1xxxxxxxxx", "int_hsout2xxxxxxxxx", "int_hsout3xxxxxxxxx"] as const;
const IN = "int_hsin1xxxxxxxxxx";

/** What P2–P6 wrote: three outbound calls (an answered one wrapped up and corrected, a busy one, a list call), an inbound one. */
async function seed() {
  await sql`INSERT INTO tenants (id, name) VALUES ('tnt_hs', 'History')`;
  await sql`INSERT INTO clients (id, tenant_id, name) VALUES ('cli_hs', 'tnt_hs', 'History client')`;
  await sql`INSERT INTO numbers (id, e164, tenant_id, client_id, label, driver) VALUES ('num_hs', '+14125550123', 'tnt_hs', 'cli_hs', 'Line', 'telnyx')`;
  await sql`INSERT INTO users (id, email, name) VALUES ('usr_hsagentxxxxxxxx', 'agent@history.test', 'Agent')`;
  await sql`INSERT INTO agent_sessions (id, tenant_id, user_id, generation) VALUES ('ses_hsxxxxxxxxxxxxx', 'tnt_hs', 'usr_hsagentxxxxxxxx', 1)`;
  for (const [i, id] of OUT.entries()) {
    await sql`INSERT INTO interactions (id, tenant_id, client_id, direction, state, started_at, closed_at, number_id, outcome)
      VALUES (${id}, 'tnt_hs', 'cli_hs', 'outbound', 'closed', ${`2026-10-0${i + 1}T08:00:00Z`}, ${`2026-10-0${i + 1}T08:05:00Z`}, 'num_hs',
        ${i === 1 ? "busy" : "handled"})`;
    await sql`INSERT INTO call_admissions (id, tenant_id, client_id, interaction_id, phase, purpose, to_e164, from_number_id, verdict, profile_version)
      VALUES (${`pol_hs${i}xxxxxxxxxxxx`}, 'tnt_hs', 'cli_hs', ${id}, 'decision', 'service', '+27821234567', 'num_hs', 'admitted', 'p3-review-2026-10-10')`;
    await sql`INSERT INTO outbound_attempts (id, tenant_id, client_id, interaction_id, agent_session_id, to_e164, from_number_id, purpose, source, source_ref,
        admission_id, placement, result, created_at, answered_at, ended_at)
      VALUES (${`att_hs${i}xxxxxxxxxxxx`}, 'tnt_hs', 'cli_hs', ${id}, 'ses_hsxxxxxxxxxxxxx', '+27821234567', 'num_hs', 'service',
        ${i === 2 ? "list" : "dialpad"}, ${i === 2 ? "led_hs2xxxxxxxxxxxx" : null}, ${`pol_hs${i}xxxxxxxxxxxx`}, 'placed', ${i === 1 ? "busy" : "answered"},
        ${`2026-10-0${i + 1}T08:00:00Z`}, ${i === 1 ? null : `2026-10-0${i + 1}T08:00:10Z`}, ${`2026-10-0${i + 1}T08:05:00Z`})`;
  }
  // The answered call: wrapped up "Call back later", then corrected to "Do not call" (a correction is appended, never an overwrite).
  await event(OUT[0], "wrapup.recorded", { outcome: "call_back_later", outcomeSet: "outbound-p2", group: "connected", note: null, markDone: false }, "2026-10-01T08:06:00Z");
  await event(OUT[0], "wrapup.recorded", { outcome: "do_not_call", outcomeSet: "outbound-p2", group: "connected", note: "asked", markDone: false }, "2026-10-01T08:07:00Z");
  await event(OUT[2], "wrapup.recorded", { outcome: "left_voicemail", outcomeSet: "outbound-p2", group: "no-contact", note: null, markDone: false }, "2026-10-03T08:06:00Z");
  await sql`INSERT INTO interactions (id, tenant_id, client_id, direction, state, started_at, closed_at, number_id, outcome)
    VALUES (${IN}, 'tnt_hs', 'cli_hs', 'inbound', 'closed', '2026-10-04T08:00:00Z', '2026-10-04T08:05:00Z', 'num_hs', 'handled')`;
  await event(IN, "wrapup.recorded", { outcome: "follow_up", outcomeSet: "provisional-m1", note: null }, "2026-10-04T08:06:00Z");
  // An 8a list with a lead in each state it knew.
  await sql`INSERT INTO lists (id, tenant_id, client_id, name, state, purpose, dedupe, mapping, file_name, file_format, file_bytes, file_sha256, storage_key,
      headers, created_by, mapped_by, mapped_at, ready_at)
    VALUES ('lst_hsxxxxxxxxxxxxx', 'tnt_hs', 'cli_hs', 'Old list', 'ready', 'service', 'list', ${sql.json({ name: 0, phones: [{ column: 1 }] })}, 'l.csv', 'csv',
      1, 'x', 'lists/x.csv', ${sql.json(["Name", "Phone"])}, 'usr_hsagentxxxxxxxx', 'usr_hsagentxxxxxxxx', '2026-10-01T07:00:00Z', '2026-10-01T07:01:00Z')`;
  for (const [i, state] of (["new", "previewing", "done"] as const).entries()) {
    await sql`INSERT INTO leads (id, tenant_id, client_id, list_id, row_number, name, state, claimed_by, claimed_at, closed_at, close_reason)
      VALUES (${`led_hs${i}xxxxxxxxxxxx`}, 'tnt_hs', 'cli_hs', 'lst_hsxxxxxxxxxxxxx', ${i + 2}, ${`Lead ${i}`}, ${state},
        ${state === "previewing" ? "usr_hsagentxxxxxxxx" : null}, ${state === "previewing" ? "2026-10-05T08:00:00Z" : null},
        ${state === "done" ? "2026-10-03T08:06:00Z" : null}, ${state === "done" ? "called" : null})`;
    await sql`INSERT INTO lead_numbers (id, lead_id, tenant_id, client_id, e164, kind, position, raw, active, zone, zone_source)
      VALUES (${`lnm_hs${i}xxxxxxxxxxxx`}, ${`led_hs${i}xxxxxxxxxxxx`}, 'tnt_hs', 'cli_hs', ${`+2782123456${i}`}, 'mobile', 1, '082', true, 'Africa/Johannesburg', 'number')`;
  }
}

describe("0053: the fixed outcome sets become the built-in configurable ones, and no history is lost", () => {
  it("the two built-in sets are rows, value for value what the code shipped, each with its version 1", async () => {
    const rows = await sql<{ id: string; builtin_key: string; tenant_id: string | null; direction: string; version: number; definition: OutcomeSetDefinition }[]>`
      SELECT id, builtin_key, tenant_id, direction, version, definition FROM outcome_sets ORDER BY builtin_key`;
    expect(rows.map(r => ({ id: r.id, key: r.builtin_key, tenant: r.tenant_id, direction: r.direction, version: r.version }))).toEqual([
      { id: BUILTIN_OUTBOUND.id, key: "outbound-p2", tenant: null, direction: "outbound", version: 1 },
      { id: BUILTIN_INBOUND.id, key: "provisional-m1", tenant: null, direction: "inbound", version: 1 }]);
    expect(rows[0].definition).toEqual(BUILTIN_OUTBOUND.definition);
    expect(rows[1].definition).toEqual(BUILTIN_INBOUND.definition);
    const versions = await sql<{ set_id: string; version: number; definition: OutcomeSetDefinition }[]>`SELECT set_id, version, definition FROM outcome_set_versions ORDER BY set_id`;
    expect(versions).toEqual(expect.arrayContaining([{ set_id: BUILTIN_OUTBOUND.id, version: 1, definition: BUILTIN_OUTBOUND.definition },
      { set_id: BUILTIN_INBOUND.id, version: 1, definition: BUILTIN_INBOUND.definition }]));
  });

  it("every outbound attempt already made is pinned to the built-in outbound set's version 1, its ring time 25 s, no campaign — and keeps what it was", async () => {
    const rows = await sql<{ id: string; outcome_set_id: string; outcome_set_version: number; ring_seconds: number; campaign_id: string | null; placement: string;
      result: string | null; source: string; disposition: string | null }[]>`SELECT id, outcome_set_id, outcome_set_version, ring_seconds, campaign_id, placement,
      result, source, disposition FROM outbound_attempts ORDER BY id`;
    expect(rows).toEqual([
      { id: "att_hs0xxxxxxxxxxxx", outcome_set_id: BUILTIN_OUTBOUND.id, outcome_set_version: 1, ring_seconds: 25, campaign_id: null, placement: "placed", result: "answered",
        source: "dialpad", disposition: "do_not_call" },
      { id: "att_hs1xxxxxxxxxxxx", outcome_set_id: BUILTIN_OUTBOUND.id, outcome_set_version: 1, ring_seconds: 25, campaign_id: null, placement: "placed", result: "busy",
        source: "dialpad", disposition: null },
      { id: "att_hs2xxxxxxxxxxxx", outcome_set_id: BUILTIN_OUTBOUND.id, outcome_set_version: 1, ring_seconds: 25, campaign_id: null, placement: "placed", result: "answered",
        source: "list", disposition: "left_voicemail" }]);
  });

  it("every wrap-up ever logged still names an outcome of the set it names — with the same group and label", async () => {
    const events = await sql<{ payload: { outcome: string; outcomeSet: string; group?: string } }[]>`SELECT payload FROM call_events WHERE type = 'wrapup.recorded' ORDER BY log_position`;
    expect(events).toHaveLength(4);
    const sets = new Map((await sql<{ builtin_key: string; definition: OutcomeSetDefinition }[]>`SELECT builtin_key, definition FROM outcome_sets`)
      .map(r => [r.builtin_key, r.definition]));
    for (const { payload } of events) {
      const found = findOutcome(sets.get(payload.outcomeSet)!, payload.outcome);
      expect({ outcome: payload.outcome, found: !!found }).toEqual({ outcome: payload.outcome, found: true });
      if (payload.group) expect(found!.group.code).toBe(payload.group);
    }
    // The log itself is untouched: same four events, same payloads, nothing rewritten.
    expect(events.map(e => e.payload.outcome)).toEqual(["call_back_later", "do_not_call", "left_voicemail", "follow_up"]);
  });

  it("8a's lists and leads are as they were: no campaign, the same states and close reasons, nothing planned", async () => {
    const [list] = await sql<{ campaign_id: string | null; state: string }[]>`SELECT campaign_id, state FROM lists`;
    expect(list).toEqual({ campaign_id: null, state: "ready" });
    const leads = await sql<{ id: string; state: string; close_reason: string | null; next_eligible_at: Date | null; verdict: string | null; caller_number_id: string | null }[]>`
      SELECT id, state, close_reason, next_eligible_at, verdict, caller_number_id FROM leads ORDER BY id`;
    expect(leads.map(l => [l.state, l.close_reason, l.next_eligible_at, l.verdict, l.caller_number_id])).toEqual([
      ["new", null, null, null, null], ["previewing", null, null, null, null], ["done", "called", null, null, null]]);
  });

  it("the built-ins can't be edited or deleted, and a version, once written, never changes", async () => {
    await expect(sql`UPDATE outcome_sets SET name = 'Mine' WHERE builtin_key = 'outbound-p2'`).rejects.toThrow(/built-in/);
    await expect(sql`DELETE FROM outcome_sets WHERE builtin_key = 'outbound-p2'`).rejects.toThrow();
    await expect(sql`UPDATE outcome_set_versions SET definition = '{"groups":[]}' WHERE set_id = ${BUILTIN_OUTBOUND.id}`).rejects.toThrow(/append-only/);
  });
});
