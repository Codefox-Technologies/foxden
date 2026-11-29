/** Run only this enrichment, never the unrelated email/job queue. Dry run by default. */
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { db, sql } from "@/db/client";
import { companies, contacts } from "@/db/schema";
import { personName } from "@/modules/contact-photos/parse";
import { refreshContactPhotos } from "@/modules/contact-photos/service";

async function main() {
  const run = process.argv.includes("--run");
  const force = process.argv.includes("--force");
  const rows = await db.select({ companyId: companies.id, website: companies.website, firstName: contacts.firstName, lastName: contacts.lastName }).from(contacts).innerJoin(companies, eq(companies.id, contacts.companyId)).where(and(isNull(contacts.avatarUrl), isNull(contacts.archivedAt), isNotNull(companies.website)));
  const ids = [...new Set(rows.filter((r) => personName(`${r.firstName} ${r.lastName}`)).map((r) => r.companyId))];
  console.log(JSON.stringify({ mode: run ? "run" : "dry_run", companies: ids.length, namedContacts: rows.filter((r) => personName(`${r.firstName} ${r.lastName}`)).length }));
  if (!run) return;
  let saved = 0, checked = 0, completed = 0;
  // A small concurrency limit; each company's crawler has its own strict budget.
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (ids.length) {
      const companyId = ids.shift()!;
      const result = await refreshContactPhotos({ companyId, force });
      saved += result.saved;
      checked += result.checked;
      console.log(JSON.stringify({ completed: ++completed, companyId, ...result }));
    }
  }));
  console.log(JSON.stringify({ saved, checked, companies: completed }));
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => sql.end({ timeout: 5 }));
