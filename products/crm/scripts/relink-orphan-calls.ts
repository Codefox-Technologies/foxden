/**
 * One-shot operator lever: link the calls stored with nobody to whoever owns
 * the number now (their mobile, direct line, HQ line or company number, by
 * `matchCallNumber`'s rule). The worker runs the same sweep hourly
 * (`call.relink_unmatched`) and the admin `relink_calls` MCP tool runs it on
 * demand; this is for an instance without a worker, or right after
 * `scripts/renormalize-phones.ts`. Idempotent: a call already linked is skipped.
 *
 * Email history is NOT swept here: the Google auto-sync's first-run backfill
 * already pulls 90 days of mail for every contact that exists at a rep's first
 * sync, so existing contacts get their correspondence on deploy automatically.
 *
 *   source .env && npx tsx scripts/relink-orphan-calls.ts [--dry-run]
 */
import { db } from "@/db/client";
import { relinkUnmatchedCalls } from "@/modules/calls/relink";
import { getSettings } from "@/modules/settings/registry";

async function main() {
  // The dialling region and business clock may be the instance's own rows, remembered by a settings read.
  await getSettings(db);
  const res = await relinkUnmatchedCalls(db, { run: !process.argv.includes("--dry-run") });
  for (const c of res.linked) console.log(`${c.callId} → ${c.contactId} (${c.contactName}) via ${c.via}`);
  console.log(`\n${res.linked.length} of ${res.callsWithNobody} calls with nobody ${res.dryRun ? "would be relinked" : "relinked"}.`);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
