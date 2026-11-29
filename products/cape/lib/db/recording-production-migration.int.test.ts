import { copyFileSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROFILE_B_DECLARATIONS } from "@/lib/recording/profile-b";
import { dropScratchDatabase } from "@/lib/test/scratch-db";

/**
 * 0079 on the two kinds of database it meets: production's, where E4's experiment never ran and no profile B row exists
 * (so no call was ever recorded), and the spike's, where the experiment declared both profiles with no evidence and
 * 0050/0055 since changed a column on one. A scratch database of this run's own, migrated to 0077, seeded as the spike's
 * was, taken to the head, read back. Dropped afterwards.
 */
const MIGRATIONS = path.join(__dirname, "migrations");
const base = new URL(process.env.CAPE_TEST_OWNER_DATABASE_URL ?? process.env.DATABASE_URL!);
const scratchName = `${base.pathname.slice(1)}_rec0079`;
const scratchUrl = Object.assign(new URL(base), { pathname: `/${scratchName}` }).toString();
let admin: postgres.Sql;
let sql: postgres.Sql;

function migrationsUpTo(last: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "cape-0079-"));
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
  await migrate(migrationsUpTo("0077_power_outside_hours.sql"));
  sql = postgres(scratchUrl, { max: 1, onnotice: () => {} });
  // The spike's Twilio row, exactly as the experiment's `ensureProfileB` wrote it (no evidence), with a column a later
  // migration would never touch changed by hand, to show 0079 changes only the evidence and topologies.
  await sql`INSERT INTO recording_profiles (id, driver, label, topologies, declared_channels, channel_identity, captures_hold, pausable, stoppable,
    capture_stop_mechanism, start_boundary, processing_region, evidence_ref, captures_whisper)
    VALUES ('twilio-b-customer-leg', 'twilio', 'B — customer-leg two-channel', ARRAY['inbound-main-customer'], 2, 'guaranteed', 'unknown', 'yes', 'yes',
      'stop', 'join', 'us1', NULL, 'no')`;
  await sql`INSERT INTO tenants (id, name) VALUES ('tnt_mig', 'Migrated')`;
  await sql`INSERT INTO recording_policies (tenant_id, record_calls, retention_days) VALUES ('tnt_mig', true, 90)`;
  await migrate(MIGRATIONS);
}, 90_000);
afterAll(async () => {
  await sql?.end();
  if (admin) await dropScratchDatabase(admin, scratchName);
}, 60_000);

describe("0079: profile B gets G4's evidence, and the policy gets the notice", () => {
  it("both profiles are declared with their evidence and topologies — inserted where missing, given evidence where the experiment left none", async () => {
    const rows = await sql<{ id: string; topologies: string[]; evidence_ref: string | null; captures_whisper: string; processing_region: string | null }[]>`
      SELECT id, topologies, evidence_ref, captures_whisper, processing_region FROM recording_profiles WHERE id LIKE '%-b-customer-leg' ORDER BY id`;
    expect(rows).toEqual([
      { id: "telnyx-b-customer-leg", topologies: ["inbound-main-customer", "outbound-main-customer"], evidence_ref: PROFILE_B_DECLARATIONS.telnyx.evidenceRef,
        captures_whisper: "unknown", processing_region: null },
      // The spike's row: evidence and topologies from 0079, every other column as it was.
      { id: "twilio-b-customer-leg", topologies: ["inbound-main-customer", "outbound-main-customer"], evidence_ref: PROFILE_B_DECLARATIONS.twilio.evidenceRef,
        captures_whisper: "no", processing_region: "us1" },
    ]);
  });

  it("a saved policy keeps its settings and has the notice on, in the default words", async () => {
    expect(await sql`SELECT record_calls, retention_days, notice, notice_text FROM recording_policies WHERE tenant_id = 'tnt_mig'`)
      .toEqual([{ record_calls: true, retention_days: 90, notice: true, notice_text: null }]);
  });

  it("the notice's words are bounded as every spoken prompt is (1–400 characters)", async () => {
    await sql`UPDATE recording_policies SET notice_text = ${"x".repeat(400)} WHERE tenant_id = 'tnt_mig'`;
    for (const bad of ["", "x".repeat(401)])
      await expect(sql`UPDATE recording_policies SET notice_text = ${bad} WHERE tenant_id = 'tnt_mig'`).rejects.toThrow(/recording_policies_notice_text_bounded/);
  });
});
