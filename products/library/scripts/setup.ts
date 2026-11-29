/**
 * The setup file from the command line (lib/setup/), as an admin, for an operator on the box:
 *
 *   node --import tsx scripts/setup.ts export --as <admin address> [--out <setup.json>]
 *   node --import tsx scripts/setup.ts apply  --as <admin address> --file <setup.json> [--dry-run]
 *
 * `export` writes the organisation's configuration as one file (to --out, else standard output) and lists what it
 * could not carry on standard error. `apply` applies one as that admin, the same as Settings, Organisation's "Apply a
 * setup": a person applying it, so the switches that let AI do more apply too. `--dry-run` says what it would change
 * and changes nothing. Both print JSON; apply exits 1 when the file is refused, and 2 when it applied with something
 * kept (each kept change says why). Needs the app's environment (DATABASE_URL, APP_SECRET, BASE_URL).
 */
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { closeDb, getDb } from "@/lib/db/client";
import { operator } from "@/lib/import/operator";
import { applySetup } from "@/lib/setup/apply";
import { exportSetup } from "@/lib/setup/read";

const USAGE = "usage: setup.ts export --as <admin address> [--out <setup.json>]\n       setup.ts apply --as <admin address> --file <setup.json> [--dry-run]";

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { as: { type: "string" }, out: { type: "string" }, file: { type: "string" }, "dry-run": { type: "boolean" } },
  });
  const verb = positionals[0];
  if (verb !== "export" && verb !== "apply") throw new Error(USAGE);
  const admin = await operator(getDb(), values.as);
  if (admin.role !== "admin") throw new Error(`${admin.email} is not a manager here: a setup is a manager's.`);
  if (verb === "export") {
    const { setup, leftOut } = await exportSetup(getDb(), admin);
    const text = `${JSON.stringify(setup, null, 2)}\n`;
    if (values.out) await writeFile(values.out, text);
    else process.stdout.write(text);
    for (const line of leftOut) console.error(`left out: ${line}`);
    return;
  }
  if (!values.file) throw new Error(USAGE);
  const result = await applySetup(getDb(), admin, await readFile(values.file, "utf8"), { dryRun: !!values["dry-run"], by: "cli" });
  console.log(JSON.stringify(result, null, 2));
  if (result.changes.some((c) => c.kind === "kept")) process.exitCode = 2;
}

main()
  .then(closeDb)
  .catch(async (e) => {
    console.error(e instanceof Error ? e.message : e);
    await closeDb();
    process.exit(1);
  });
