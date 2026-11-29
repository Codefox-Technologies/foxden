/**
 * The markdown-folder importer with git history (design Appendix A.3), as an admin:
 *
 *   node --import tsx scripts/import-git.ts --as <admin address> --repo <path> --map <map.json> [--ref main] [--dry-run]
 *
 * The map says which space each folder goes to: a file an install keeps with the rest of its own configuration,
 * beside its setup file, never in this product. A dry run reads git and the database and writes nothing; a real run is idempotent,
 * adding only commits not imported before. Prints the report. Needs the app's environment
 * (DATABASE_URL, the file store).
 */
import { parseArgs } from "node:util";
import { closeDb, getDb } from "@/lib/db/client";
import { importGit, readMap } from "@/lib/import/git";
import { operator } from "@/lib/import/operator";

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { as: { type: "string" }, repo: { type: "string" }, map: { type: "string" }, ref: { type: "string" }, "dry-run": { type: "boolean" } },
  });
  if (!values.repo || !values.map) throw new Error("usage: import-git.ts --as <admin address> --repo <path> --map <map.json> [--ref main] [--dry-run]");
  const importer = await operator(getDb(), values.as);
  const report = await importGit({ importer, repo: values.repo, ref: values.ref, map: await readMap(values.map), dryRun: !!values["dry-run"] });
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
