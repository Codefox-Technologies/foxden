/**
 * `npx tsx scripts/caller-number-keys.ts [--rekey]`, with DATABASE_URL and APP_SECRET. Run `--rekey` with the NEW
 * secret, once Next and the worker run on it. Until it has run, a number's earlier calls are not found: caller
 * history looks empty, never wrong.
 */
import { parseArgs } from "node:util";
import postgres from "postgres";
import { callerNumberKeysMatch, rekeyCallerNumbers } from "@/lib/calls/rekey";

async function main() {
  const { values } = parseArgs({ options: { rekey: { type: "boolean", default: false } } });
  const url = process.env.DATABASE_URL, secret = process.env.APP_SECRET;
  if (!url) throw new Error("DATABASE_URL is required");
  if (!secret || secret.length < 32) throw new Error("APP_SECRET (at least 32 characters) is required: the keys are derived from it");
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const before = await callerNumberKeysMatch(sql, secret);
    const { keyed } = await rekeyCallerNumbers(sql, secret, { all: !!values.rekey });
    console.log(`${keyed} caller number(s) keyed${values.rekey ? " (every key, under this APP_SECRET)" : " (missing keys only)"}.`);
    if (before === false && !values.rekey) console.log("Stored keys were made under another APP_SECRET: run again with --rekey.");
  } finally {
    await sql.end();
  }
}
main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exit(1); });
