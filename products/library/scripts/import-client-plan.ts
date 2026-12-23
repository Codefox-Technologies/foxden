/**
 * node --import tsx scripts/import-client-plan.ts --as <admin address> --plan <import-plan.ready.json>
 * [--dry-run]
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
