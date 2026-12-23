import { readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { truncateAll } from "@codefox/shared/testing/truncate.ts";
import { sql } from "@/lib/db/client";

/** The suite can run as `cape_app`, which may not TRUNCATE, so the reset then goes through the owner's connection. */
const ownerUrl = process.env.CAPE_TEST_OWNER_DATABASE_URL;
const resetSql = ownerUrl ? postgres(ownerUrl, { max: 1, onnotice: () => {} }) : sql;
/**
 * The owner's connection (the suite's own when no owner URL is set): for a test's DDL (the fault-injection triggers
 * some tests add and drop), which only an owner may.
 */
export const ownerSql = resetSql;

/**
 * The call log and the access log are append-only, and a trigger refuses even the owner. A test that back-dates them
 * does it here, through the trigger's test hatch.
 */
export async function rewriteLog(write: (tx: postgres.TransactionSql) => Promise<unknown>): Promise<void> {
  await resetSql.begin(async tx => {
    await tx`SELECT set_config('cape.allow_log_rewrite', 'on', true)`;
    await write(tx);
  });
}

/**
 * Not real prices, only small enough that a test's calls fit the day's budget. A test of the declared rates calls
 * `restoreDeclaredRates`.
 */
export const TEST_RATES = [
  { driver: "telnyx", country: "*", kind: "*", component: "termination", usdPerMin: 0.05 },
  { driver: "telnyx", country: "ZA", kind: "mobile", component: "termination", usdPerMin: 0.05 },
  { driver: "telnyx", country: "ZA", kind: "landline", component: "termination", usdPerMin: 0.05 },
  ...(["termination", "platform", "conference", "recording", "browser"] as const).map(component => ({ driver: "twilio", country: "*", kind: "*", component,
    usdPerMin: component === "termination" ? 0.05 : 0.004 })),
];

/**
 * The tables emptied come from `pg_tables`, so a table a migration adds can never leak rows into the next test. Only
 * what must survive is listed.
 */
const RESET_KEEPS = [
  "schema_migrations", "instance_settings",
  "public_holidays", "call_rates",
] as const;

export async function resetDb(): Promise<void> {
  await truncateAll(resetSql, {
    keep: RESET_KEEPS,
    // The admission ledgers refuse TRUNCATE unless this transaction says otherwise: the one caller allowed through.
    before: async tx => { await tx.unsafe("SELECT set_config('cape.allow_ledger_truncate', 'on', true)"); },
    after: async t => {
      // `truncateAll` hands back the transaction it opened: a postgres.js one, so the tagged form below is its own.
      const tx = t as postgres.TransactionSql;
      // `call_rates` is reference data seeded by migrations: what a test or a bill added goes, and the test world's rates
      // are written over whatever row they share a key with.
      await tx`DELETE FROM call_rates WHERE source IN ('billed', 'test')`;
      // The declared Twilio rows are more specific than the test world's (country `*`), so they would price every test's
      // Twilio call instead.
      await tx`DELETE FROM call_rates WHERE driver = 'twilio' AND source = 'declared'`;
      for (const r of TEST_RATES) await tx`INSERT INTO call_rates (driver, country, number_kind, origin, component, usd_per_min, increment_seconds, source, note)
        VALUES (${r.driver}, ${r.country}, ${r.kind}, '*', ${r.component}, ${r.usdPerMin}, 60, 'test', 'integration test world')
        ON CONFLICT (driver, country, number_kind, origin, component) DO UPDATE SET usd_per_min = EXCLUDED.usd_per_min, increment_seconds = 60,
          source = 'test', note = EXCLUDED.note, source_url = NULL`;
      // The install's row is kept, but a test's Telnyx outbound profile bounds are not: back to Cape's defaults.
      await tx`UPDATE instance_settings SET telnyx_profile = NULL`;
      await tx.unsafe(builtinOutcomeSets());
    },
  });
}

/** The built-in outcome sets, exactly as the migration writes them (the statements between its `builtins:` markers). */
function builtinOutcomeSets(): string {
  const file = readFileSync(path.join(__dirname, "../db/migrations/0053_campaigns.sql"), "utf8");
  return file.slice(file.indexOf("-- builtins:begin"), file.indexOf("-- builtins:end"));
}
