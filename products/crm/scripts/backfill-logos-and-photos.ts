/**
 * Find a logo for every company and a photo for every person that has none,
 * the same way the Settings button and backfill_logos_and_photos do, but run
 * here rather than queued, so it needs no worker. Dry run by default: it prints
 * the coverage and what it would read.
 *
 *   npx tsx scripts/backfill-logos-and-photos.ts            # dry run
 *   npx tsx scripts/backfill-logos-and-photos.ts --run      # read sites, save logos and photos
 *
 * A database that is not on this machine is refused unless --allow-remote is
 * passed. The instance's own switches still apply: websites from email
 * addresses (company_website_from_email), Gravatar (gravatar_photos) and the
 * logo services' keys. Team pages are read either way, as an explicit request.
 */
import { db, sql } from "@/db/client";
import { backfillPlan, logoAndPhotoCoverage } from "@/modules/brand-kit/backfill";
import { refreshBrandKit } from "@/modules/brand-kit/service";
import { refreshContactPhotos } from "@/modules/contact-photos/service";
import { getSettings } from "@/modules/settings/registry";

async function main() {
  const host = new URL(process.env.DATABASE_URL!).hostname;
  if (!["localhost", "127.0.0.1", "[::1]"].includes(host) && !process.argv.includes("--allow-remote")) {
    throw new Error(`The database is on ${host}, not this machine. Pass --allow-remote to run against it anyway.`);
  }
  const run = process.argv.includes("--run");
  const settings = await getSettings(db);
  const plan = await backfillPlan(db);
  console.log(JSON.stringify({
    mode: run ? "run" : "dry_run",
    before: await logoAndPhotoCoverage(db),
    companiesToRead: plan.logos.length,
    companiesForPhotos: plan.photos.length,
    peopleForGravatar: plan.people.length,
    websitesFromEmail: settings.companyWebsiteFromEmail,
    gravatar: settings.gravatarPhotos,
    logoService: settings.brandfetchClientId ? "brandfetch" : settings.logoDevKey ? "logo.dev" : "none",
  }));
  if (!run) return;

  const tally: Record<string, number> = {};
  const count = (key: string) => (tally[key] = (tally[key] ?? 0) + 1);
  const photos = { saved: 0, checked: 0 };
  const findPhotos = async (target: { companyId?: string; contactId?: string }) => {
    const result = await refreshContactPhotos({ ...target, site: true, gravatar: settings.gravatarPhotos });
    photos.saved += result.saved;
    photos.checked += result.checked;
  };
  // Four sites at a time; each read has its own byte, time and request budget.
  const queue = [...plan.logos];
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const companyId = queue.shift()!;
      const res = await refreshBrandKit({ companyId });
      count(res.ok ? (res.kit.logo.mark ? "mark" : res.kit.logo.hotlink ? "logo_service" : "no_logo") : res.reason);
      if (res.websiteFromPeople) count("website_from_email");
      await findPhotos({ companyId });
    }
  }));
  for (const companyId of plan.photos) await findPhotos({ companyId });
  for (const contactId of plan.people) await findPhotos({ contactId });
  console.log(JSON.stringify({ companies: tally, photos, after: await logoAndPhotoCoverage(db) }));
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }).finally(() => sql.end({ timeout: 5 }));
