/**
 * One-time JSONL backlog import: replays the website
 * contact-form fallback file into the CRM so no historical lead is
 * lost. Historical submissions become leads in the New bucket + timeline
 * but NO first-response SLA task (they must not flood today's queue).
 *
 * Usage:
 *   DATABASE_URL=... npm run import:jsonl -- /path/to/contact-submissions.jsonl
 */
import { readFile } from "node:fs/promises";
import { db, sql } from "../src/db/client";
import { getSettings } from "../src/modules/settings/registry";
import { processWebsiteLead } from "../src/modules/capture/service";
import { websiteLeadSchema } from "../src/modules/capture/validation";

const filePath = process.argv[2] ?? "";
if (!filePath) {
  console.error("Usage: DATABASE_URL=... npm run import:jsonl -- /path/to/contact-submissions.jsonl");
  process.exit(1);
}

/** Accept a few historical field spellings. */
function normalizeRecord(raw: Record<string, unknown>): Record<string, unknown> {
  return {
    name: raw.name ?? raw.fullName ?? raw.full_name,
    email: raw.email,
    company: raw.company ?? raw.companyName ?? raw.company_name ?? null,
    phone: raw.phone ?? raw.phoneNumber ?? raw.phone_number ?? null,
    website: raw.website ?? raw.url ?? null,
    language: "en",
    message: raw.message ?? raw.msg ?? "",
    submittedAt: raw.submittedAt ?? raw.submitted_at ?? raw.createdAt ?? raw.timestamp,
  };
}

async function main(): Promise<void> {
  // The dialling region and business clock may be the instance's own rows, remembered by a settings read.
  await getSettings(db);
  const content = await readFile(filePath, "utf8");
  const lines = content.split("\n").filter((l) => l.trim() !== "");
  console.log(`Importing ${lines.length} submission(s) from ${filePath}`);

  let imported = 0;
  let mergedIntoExisting = 0;
  let failed = 0;

  for (const [i, line] of lines.entries()) {
    try {
      const raw = JSON.parse(line) as Record<string, unknown>;
      const lead = websiteLeadSchema.parse(normalizeRecord(raw));
      const result = await db.transaction((tx) =>
        processWebsiteLead(tx, lead, {
          sourceDetail: "jsonl-backlog",
          createSlaTask: false,
        }),
      );
      if (result.createdLead) imported++;
      else mergedIntoExisting++;
    } catch (err) {
      failed++;
      console.error(`  line ${i + 1}: ${err instanceof Error ? err.message : err}`);
    }
  }

  console.log(
    `Done. ${imported} new lead(s), ${mergedIntoExisting} merged into existing, ${failed} failed.`,
  );
  await sql.end();
}

main().catch(async (err) => {
  console.error(err);
  await sql.end();
  process.exit(1);
});
