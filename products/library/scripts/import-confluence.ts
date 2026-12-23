/**
 * node --import tsx scripts/import-confluence.ts --as <admin address> --from <export.zip or folder>
 * --space <slug or name> [--type <space type key>] [--visibility org|admins|private] [--skip <patterns,
 * comma-separated, or none>] [--dry-run]
 */
import { parseArgs } from "node:util";
import { closeDb, getDb } from "@/lib/db/client";
import { importConfluence } from "@/lib/import/confluence";
import { openExport } from "@/lib/import/export-files";
import { operator } from "@/lib/import/operator";
import { skipOption } from "@/lib/import/renditions";

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { as: { type: "string" }, from: { type: "string" }, space: { type: "string" }, type: { type: "string" }, visibility: { type: "string" }, skip: { type: "string" }, "dry-run": { type: "boolean" } },
  });
  if (!values.from || !values.space) throw new Error("usage: import-confluence.ts --as <admin address> --from <export.zip | folder> --space <slug or name> [--type <space type key>] [--visibility org|admins|private] [--skip <patterns, comma-separated | none>] [--dry-run]");
  const importer = await operator(getDb(), values.as);
  const report = await importConfluence({
    importer,
    files: await openExport(values.from),
    space: { name: values.space, type: values.type, visibility: values.visibility },
    dryRun: !!values["dry-run"],
    skip: skipOption(values.skip),
  });
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok || report.space.outcome === "refused") process.exitCode = 1;
}

main()
  .then(closeDb)
  .catch(async (e) => {
    console.error(e instanceof Error ? e.message : e);
    await closeDb();
    process.exit(1);
  });
