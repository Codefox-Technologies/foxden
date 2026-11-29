import { copyFileSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dropScratchDatabase } from "@/lib/test/scratch-db";

/**
 * 0081 on a database that has been dialling: the provider account's never-chosen USD 25 (Twilio's rows only — Telnyx's
 * profile stops there itself), the Twilio profile's borrowed 3-leg cap, and 0060's country-wide looked-up rows (GB at a
 * premium prefix's 1.0479). A scratch database of this run's own, migrated to 0079, seeded, taken to the head, read back.
 */
const MIGRATIONS = path.join(__dirname, "migrations");
const base = new URL(process.env.CAPE_TEST_OWNER_DATABASE_URL ?? process.env.DATABASE_URL!);
const scratchName = `${base.pathname.slice(1)}_exp0081`;
const scratchUrl = Object.assign(new URL(base), { pathname: `/${scratchName}` }).toString();
let admin: postgres.Sql;
let sql: postgres.Sql;

function migrationsUpTo(last: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "cape-0081-"));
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
  await migrate(migrationsUpTo("0079_recording_in_production.sql"));
  sql = postgres(scratchUrl, { max: 1, onnotice: () => {} });
  await sql`INSERT INTO reservation_scopes (class, scope_key, cap) VALUES
    ('spend', 'account:twilio:AC0000', 25), ('spend', 'account:twilio:AC1111', 40), ('spend', 'account:telnyx:f558', 25),
    ('leg-concurrency', 'profile:twilio:AC0000:outbound', 3), ('leg-concurrency', 'profile:telnyx:f558:outbound', 3), ('spend', 'client:cli_a', 50)`;
  await sql`INSERT INTO call_rates (driver, country, number_kind, origin, component, usd_per_min, increment_seconds, source, samples, observed_at, source_url, note)
    VALUES ('twilio', 'GB', '*', '*', 'termination', 1.0479, 60, 'looked-up', 0, clock_timestamp(), 'https://pricing.twilio.com/v2/Voice/Countries/GB', 'dearest prefix')`;
  await sql`INSERT INTO tenants (id, name) VALUES ('tnt_mig', 'Migrated')`;
  await sql`INSERT INTO outbound_settings (tenant_id, countries, purposes) VALUES ('tnt_mig', '["ZA", "GB"]'::jsonb, '{"agent": ["reply"], "lead": ["reply"]}'::jsonb)`;
  await migrate(MIGRATIONS);
}, 90_000);
afterAll(async () => {
  await sql?.end();
  if (admin) await dropScratchDatabase(admin, scratchName);
}, 60_000);

describe("0081: what a call sets aside", () => {
  it("Twilio's never-chosen USD 25 account cap becomes 100; a cap someone set, and Telnyx's (its profile's own limit), are kept", async () => {
    expect(await sql`SELECT scope_key, cap::float8 AS cap FROM reservation_scopes WHERE class = 'spend' ORDER BY scope_key`).toEqual([
      { scope_key: "account:telnyx:f558", cap: 25 }, { scope_key: "account:twilio:AC0000", cap: 100 }, { scope_key: "account:twilio:AC1111", cap: 40 },
      { scope_key: "client:cli_a", cap: 50 }]);
  });

  it("a Twilio profile's live legs are tracked, not capped (the 3 is the Telnyx profile's); Telnyx's stay at 3", async () => {
    expect(await sql`SELECT scope_key, cap::float8 AS cap FROM reservation_scopes WHERE class = 'leg-concurrency' ORDER BY scope_key`).toEqual([
      { scope_key: "profile:telnyx:f558:outbound", cap: 3 }, { scope_key: "profile:twilio:AC0000:outbound", cap: null }]);
  });

  it("the country-wide looked-up rows are gone (the price lists replace them); declared rows stay", async () => {
    expect(await sql`SELECT 1 FROM call_rates WHERE source = 'looked-up'`).toHaveLength(0);
    expect((await sql`SELECT 1 FROM call_rates WHERE driver = 'twilio' AND source = 'declared' AND country = 'ZA'`).length).toBeGreaterThan(0);
    expect(await sql`SELECT count(*)::int AS n FROM call_rate_prefixes`).toEqual([{ n: 0 }]);
  });

  it("a tenant's settings gain an hour's longest call and no special-rate numbers; the new columns refuse what the screens refuse", async () => {
    expect(await sql`SELECT max_call_minutes, special_rate_numbers FROM outbound_settings`).toEqual([{ max_call_minutes: 60, special_rate_numbers: false }]);
    await expect(sql`UPDATE outbound_settings SET max_call_minutes = 241`).rejects.toThrow(/outbound_settings_max_call/);
    await expect(sql`INSERT INTO call_rate_prefixes (driver, country, destination_prefix, usd_per_min) VALUES ('twilio', 'GB', '+44', 0.01)`).rejects.toThrow();
  });
});
