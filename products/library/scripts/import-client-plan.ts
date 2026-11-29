/**
 * The client-material importer (design §8.6, Appendix A.1), as an admin: each client's material into
 * its client space, one per Fennec company, from the client import plan (`fennec-client-import-plan`
 * v1; its README says what every field means).
 *
 *   node --import tsx scripts/import-client-plan.ts --as <admin address> --plan <import-plan.ready.json> [--dry-run]
 *
 * Every file's SHA-256 is checked against the plan. A dry run reads the plan, the files and the
 * database and writes nothing; a real run is idempotent. The plan and its files are only read.
 * Prints the report. Needs the app's environment (DATABASE_URL, the file store).
 */
import { parseArgs } from "node:util";
import { closeDb, getDb } from "@/lib/db/client";
import { importClientPlan, readPlan } from "@/lib/import/client-plan";
import { operator } from "@/lib/import/operator";

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { as: { type: "string" }, plan: { type: "string" }, "dry-run": { type: "boolean" } } });
  if (!values.plan) throw new Error("usage: import-client-plan.ts --as <admin address> --plan <plan.json> [--dry-run]");
  const importer = await operator(getDb(), values.as);
  const report = await importClientPlan({ importer, plan: await readPlan(values.plan), dryRun: !!values["dry-run"] });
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
