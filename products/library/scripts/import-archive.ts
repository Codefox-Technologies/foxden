/**
 * Imports a `library-export.v4` archive, or a v1, v2 or v3 one (design §5.5), into this install, as an admin:
 *
 *   node --import tsx scripts/import-archive.ts --as <admin address> <file.tar.gz>
 *
 * The archive is checked whole against its manifest before anything is written; running it again
 * adds only what is not here yet. Prints the report: what came in, what was skipped and why, every
 * version, comment, thread or proposal the exporter withheld, every version name changed, and every record
 * left out with why. Importing tells nobody anything (no notice, no mail, no watch). Needs the app's environment
 * (DATABASE_URL, the file store).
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
