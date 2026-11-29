#!/usr/bin/env tsx
// usage: DATABASE_URL=… tsx scripts/export-csv.ts <formKey> [out.csv]
import { writeFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { db, sql } from "@/lib/db/client";
import { forms } from "@/lib/db/schema";
import { enqueueCsvExport, runCsvExport } from "@/lib/exports/run";
import { getObject } from "@/lib/storage";

// Wrapped in an async fn rather than top-level await: package.json has no
// "type": "module", so Node/tsx treat this .ts file as CommonJS, which
// esbuild rejects for top-level await (see lib/jobs/worker.ts for the same
// convention).
async function main() {
  const [formKey, out] = process.argv.slice(2);
  if (!formKey) {
    console.error("usage: export-csv.ts <formKey> [out.csv]");
    process.exit(2);
  }
  const [form] = await db.select().from(forms).where(eq(forms.key, formKey)).limit(1);
  if (!form) {
    console.error(`no form with key ${formKey}`);
    process.exit(2);
  }
  // Inline, not via the worker: enqueues the export row + job, then runs
  // the job's handler directly so the CLI doesn't need a worker process.
  const exportId = await enqueueCsvExport(form.id);
  await runCsvExport(exportId);
  const bytes = await getObject(`exports/${exportId}.csv`);
  const outPath = out ?? `./${formKey}.csv`;
  writeFileSync(outPath, bytes);
  console.log(`exported ${formKey} → ${outPath}`);
  await sql.end();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
