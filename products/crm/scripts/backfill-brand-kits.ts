/**
 * One-shot operator lever: enqueue a brand-kit scrape for every company that
 * has a website but no kit yet. Safe to re-run (already-scraped companies are
 * skipped; the scrape itself is free). The worker drains the queue.
 *
 * It refuses while brand_kit_auto_scrape is off: the worker skips every job
 * this queues, so it would report a count and read nothing.
 *
 *   source .env && npx tsx scripts/backfill-brand-kits.ts
 */
import { and, isNotNull, isNull } from "drizzle-orm";
import { db } from "@/db/client";
import { companies } from "@/db/schema";
import { enqueueJob } from "@/modules/jobs/service";
import { getSettings } from "@/modules/settings/registry";

async function main() {
  if (!(await getSettings(db)).brandKitAutoScrape) {
    console.error(
      "brand_kit_auto_scrape is off, so the worker would skip every scrape this queued. Nothing was queued.\n" +
        "Switch it on (Settings → Options, or set_setting brand_kit_auto_scrape yes) and run this again, " +
        "or read one company at a time with the Scrape now / Refresh button on its Brand kit card or refresh_company_brand_kit.",
    );
    process.exit(1);
  }
  const rows = await db
    .select({ id: companies.id, name: companies.name })
    .from(companies)
    .where(and(isNotNull(companies.website), isNull(companies.brandKit)));
  let queued = 0;
  for (const row of rows) {
    await db.transaction(async (tx) => {
      await enqueueJob(tx, "company.brand_kit", { companyId: row.id });
    });
    queued++;
    console.log(`queued ${row.id} (${row.name})`);
  }
  console.log(`\n${queued} brand-kit scrapes queued (${rows.length} candidates).`);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
