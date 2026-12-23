/**
 * node --import tsx scripts/import-archive.ts --as <admin address> <file.tar.gz>
 * Safe to run again: it adds only what is not here yet.
 */
import { parseArgs } from "node:util";
import { closeDb, getDb } from "@/lib/db/client";
import { importArchive } from "@/lib/import/archive";
import { operator } from "@/lib/import/operator";

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({ options: { as: { type: "string" } }, allowPositionals: true });
  if (positionals.length !== 1) throw new Error("usage: import-archive.ts --as <admin address> <file.tar.gz>");
  const importer = await operator(getDb(), values.as);
  const report = await importArchive({ importer, file: positionals[0]! });
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}

main()
  .then(closeDb)
  .catch(async (e) => {
    console.error(e instanceof Error ? e.message : e);
    await closeDb();
    process.exit(1);
  });
