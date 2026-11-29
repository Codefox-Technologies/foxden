import { readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { truncateAll } from "@codefox/shared/testing/truncate.ts";
import { sql } from "@/lib/db/client";

/**
 * Stage 11 P2: the suite can run as the runtime login `cape_app` (DATABASE_URL), as production does. TRUNCATE is
 * exactly what that login may not do, so the reset between tests then goes through the owner's connection,
 * `CAPE_TEST_OWNER_DATABASE_URL`. Unset, the reset uses the suite's own connection, as before.
 */
const ownerUrl = process.env.CAPE_TEST_OWNER_DATABASE_URL;
const resetSql = ownerUrl ? postgres(ownerUrl, { max: 1, onnotice: () => {} }) : sql;
/** The owner's connection (the suite's own when no owner URL is set): for a test's DDL — the fault-injection triggers
 * some tests add and drop, which only an owner may. */
export const ownerSql = resetSql;

/**
 * Full review (database I1): the call log and the access log are append-only (0070) — `cape_app` holds no UPDATE or
 * DELETE on them, and a trigger refuses even the owner. A test that back-dates them does it here: as the owner, in its
 * own transaction, through the trigger's test hatch.
 */
export async function rewriteLog(write: (tx: postgres.TransactionSql) => Promise<unknown>): Promise<void> {
  await resetSql.begin(async tx => {
    await tx`SELECT set_config('cape.allow_log_rewrite', 'on', true)`;
    await write(tx);
  });
}

/**
 * The rates the integration tests' world prices a call at (plan 03 P4): any destination with no Telnyx row, South
 * Africa from a non-SA line (0046 declares Telnyx's published 0.30 mobile / 0.2886 landline, which would refuse a 2 h
 * call on the tests' US line — this overrides it), and Twilio's fees. None are real prices, only small enough that a
 * test's calls fit the day's budget. A test of the declared rates calls `restoreDeclaredRates`; one of the unrated
 * bound deletes the test rows.
 */
export const TEST_RATES = [
  { driver: "telnyx", country: "*", kind: "*", component: "termination", usdPerMin: 0.05 },
  { driver: "telnyx", country: "ZA", kind: "mobile", component: "termination", usdPerMin: 0.05 },
  { driver: "telnyx", country: "ZA", kind: "landline", component: "termination", usdPerMin: 0.05 },
  ...(["termination", "platform", "conference", "recording", "browser"] as const).map(component => ({ driver: "twilio", country: "*", kind: "*", component,
    usdPerMin: component === "termination" ? 0.05 : 0.004 })),
];

/** 0046's declared rows, exactly as the migration writes them (the statement between its `declared:` markers). */
export async function restoreDeclaredRates(): Promise<void> {
  const file = readFileSync(path.join(__dirname, "../db/migrations/0046_za_rates.sql"), "utf8");
  const statement = file.slice(file.indexOf("-- declared:begin"), file.indexOf("-- declared:end"));
  await sql.unsafe(statement);
}

/** Twilio parity: 0057's declared Twilio rows, exactly as the migration writes them (its one INSERT). `resetDb` takes
 * them out — the test world prices Twilio by `TEST_RATES` alone — so a test that reads them puts them back first. */
export async function restoreTwilioDeclaredRates(): Promise<void> {
  const file = readFileSync(path.join(__dirname, "../db/migrations/0057_twilio_rates.sql"), "utf8");
  await sql.unsafe(file.slice(file.indexOf("INSERT INTO call_rates")));
}

/** Review I1: 0059's declared Twilio fees (its one INSERT), restored the same way. */
export async function restoreTwilioFeeRates(): Promise<void> {
  const file = readFileSync(path.join(__dirname, "../db/migrations/0059_twilio_bill.sql"), "utf8");
  await sql.unsafe(file.slice(file.indexOf("INSERT INTO call_rates")).replace("DO NOTHING", `DO UPDATE SET usd_per_min = EXCLUDED.usd_per_min,
    source = EXCLUDED.source, observed_at = EXCLUDED.observed_at, source_url = EXCLUDED.source_url, note = EXCLUDED.note`));
}

/** REVIEW-2 m8: every termination rate taken out for one test, and put back exactly as it was when it finishes
 * (`resetDb` does not re-seed the migrations' Telnyx rows). */
export async function withoutTerminationRates(): Promise<() => Promise<void>> {
  const saved = await sql`SELECT * FROM call_rates WHERE component = 'termination'`;
  await sql`DELETE FROM call_rates WHERE component = 'termination'`;
  return async () => {
    await sql`DELETE FROM call_rates WHERE component = 'termination'`;
    if (saved.length) await sql`INSERT INTO call_rates ${sql(saved as never)}`;
  };
}

/**
 * Empty every table between integration tests but the ones named in `RESET_KEEPS`: the migration ledger, the
 * instance's settings row and the reference data migrations seed.
 *
 * The tables come from `pg_tables` (`truncateAll`), not a hand-kept list, so a table a migration adds is emptied the
 * day it lands: it can no longer be forgotten here and leak rows into the next test (a test that passes alone and fails
 * in a suite). What must survive is the list somebody has to think about.
 */
const RESET_KEEPS = [
  "schema_migrations", "instance_settings",
  // Reference data seeded by migrations: `public_holidays` (0007) and `call_rates` (0043, 0046), the latter trimmed
  // and re-seeded below.
  "public_holidays", "call_rates",
] as const;

export async function resetDb(): Promise<void> {
  await truncateAll(resetSql, {
    keep: RESET_KEEPS,
    // The admission ledgers refuse TRUNCATE (0035) unless this transaction says otherwise: the one caller allowed through.
    before: async tx => { await tx.unsafe("SELECT set_config('cape.allow_ledger_truncate', 'on', true)"); },
    after: async t => {
      // `truncateAll` hands back the transaction it opened: a postgres.js one, so the tagged form below is its own.
      const tx = t as postgres.TransactionSql;
      // Plan 03 P4: `call_rates` is reference data like `public_holidays` (0043 and 0046 seed it). What a test or a bill
      // added goes, and the test world's rates are written over whatever row they share a key with (`TEST_RATES`).
      // (0081's `call_rate_prefixes` is emptied with the rest: no provider price list unless a test reads one in, `onePrice`.)
      await tx`DELETE FROM call_rates WHERE source IN ('billed', 'test')`;
      // Twilio parity: 0057's declared Twilio rows are more specific than the test world's Twilio rows (country `*`), so
      // they would price every test's Twilio call instead; tests that read them restore them (`restoreTwilioDeclaredRates`).
      await tx`DELETE FROM call_rates WHERE driver = 'twilio' AND source = 'declared'`;
      for (const r of TEST_RATES) await tx`INSERT INTO call_rates (driver, country, number_kind, origin, component, usd_per_min, increment_seconds, source, note)
        VALUES (${r.driver}, ${r.country}, ${r.kind}, '*', ${r.component}, ${r.usdPerMin}, 60, 'test', 'integration test world')
        ON CONFLICT (driver, country, number_kind, origin, component) DO UPDATE SET usd_per_min = EXCLUDED.usd_per_min, increment_seconds = 60,
          source = 'test', note = EXCLUDED.note, source_url = NULL`;
      // 0099: the install's row is kept, but a test's Telnyx outbound profile bounds are not: back to Cape's defaults.
      await tx`UPDATE instance_settings SET telnyx_profile = NULL`;
      // Plan 03 P7: the two built-in outcome sets are reference data too (0053 seeds them): written again as 0053 writes them.
      await tx.unsafe(builtinOutcomeSets());
    },
  });
}

/** 0053's built-in outcome sets, exactly as the migration writes them (the statements between its `builtins:` markers). */
function builtinOutcomeSets(): string {
  const file = readFileSync(path.join(__dirname, "../db/migrations/0053_campaigns.sql"), "utf8");
  return file.slice(file.indexOf("-- builtins:begin"), file.indexOf("-- builtins:end"));
}
