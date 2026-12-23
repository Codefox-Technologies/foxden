/**
 * node --import tsx scripts/import-git.ts --as <admin address> --repo <path> --map <map.json> [--ref main]
 * [--dry-run]
 * The map is the install's own configuration, never kept in this product.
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
