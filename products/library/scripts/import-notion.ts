/**
 * The Notion importer (design §18 phase 5), as an admin: a workspace, or any part of one, from Notion's
 * own export (Settings, Export, "Markdown & CSV", with subpages and files) into one space.
 *
 *   node --import tsx scripts/import-notion.ts --as <admin address> --from <export.zip | its folder> --space <slug or name> [--type <space type>] [--visibility org|admins|private] [--skip <patterns, comma-separated | none>] [--dry-run]
 *
 * The space is found by its slug or its name, and made (of `--type`, readable by `--visibility`, the
 * type's default when left out) when there is none. Offline: the export is only read, and Notion is never
 * called. A dry run reads the export and the database and writes nothing; a real run is idempotent, so
 * an export taken again later brings only what changed. Prints the report. Needs the app's environment
 * (DATABASE_URL, the file store).
 */
import path from "node:path";
import { parseArgs } from "node:util";
import { closeDb, getDb } from "@/lib/db/client";
import { openExport } from "@/lib/import/export-files";
import { importNotion } from "@/lib/import/notion";
import { operator } from "@/lib/import/operator";
import { skipOption } from "@/lib/import/renditions";

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { as: { type: "string" }, from: { type: "string" }, space: { type: "string" }, type: { type: "string" }, visibility: { type: "string" }, skip: { type: "string" }, "dry-run": { type: "boolean" } },
  });
  if (!values.from || !values.space) throw new Error("usage: import-notion.ts --as <admin address> --from <export.zip|folder> --space <slug or name> [--type <space type>] [--visibility org|admins|private] [--skip <patterns, comma-separated | none>] [--dry-run]");
  const importer = await operator(getDb(), values.as);
  const report = await importNotion({
    importer,
    files: await openExport(values.from),
    source: path.basename(values.from),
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
