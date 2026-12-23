/**
 * Link the calls stored with nobody to whoever owns the number now (`matchCallNumber`). The worker sweeps
 * hourly (`call.relink_unmatched`); this is for an instance without a worker, or right after
 * `scripts/renormalize-phones.ts`. Safe to run again.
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
