/**
 * Import a company's existing client material onto its Fennec records
 * plan first, read the
 * report, correct the plan, then apply it.
 *
 * Usage:
 *   npm run import:client-material -- plan <folder>... [--out <dir>] [--companies <list.json>]
 *   npm run import:client-material -- apply <import-plan.json> [--report <file.md>]
 *
 * Connection, for both: FENNEC_MCP_URL and FENNEC_MCP_KEY (or --url, --key):
 * the suite's codefox gateway (Fennec's own endpoint accepts only the
 * gateway's token) and a gateway access token. Every write is the token owner's. `plan` only
 * reads; with --companies it reads nothing at all and plans against that
 * list instead.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { applyPlan, assertPlan } from "../src/modules/client-import/apply";
import { connectFennec, offlineFennec, parseCompanyList, type FennecTools } from "../src/modules/client-import/fennec";
import { buildPlan } from "../src/modules/client-import/plan";
import { renderApplyReport, renderPlanReport } from "../src/modules/client-import/report";

const USAGE = `Usage:
  npm run import:client-material -- plan <folder>... [--out <dir>] [--companies <list.json>]
  npm run import:client-material -- apply <import-plan.json> [--report <file.md>]

  --url, --key   the codefox gateway's MCP endpoint and a token (default FENNEC_MCP_URL, FENNEC_MCP_KEY)
  --out          where plan writes import-plan.json and import-report.md (default: here)
  --companies    plan offline against a company list file instead of an instance
  --report       where apply writes its report as well as printing it`;

interface Args {
  command: string | undefined;
  positional: string[];
  flags: Map<string, string>;
}

function parseArgs(argv: string[]): Args {
  const flags = new Map<string, string>();
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--help" || a === "-h") flags.set("help", "1");
    else if (a.startsWith("--")) {
      const [name, inline] = a.slice(2).split("=", 2);
      const value = inline ?? argv[++i];
      if (value === undefined) throw new Error(`--${name} needs a value.`);
      flags.set(name!, value);
    } else positional.push(a);
  }
  return { command: positional.shift(), positional, flags };
}

async function connect(flags: Map<string, string>): Promise<FennecTools & { close?: () => Promise<void> }> {
  const url = flags.get("url") ?? process.env.FENNEC_MCP_URL;
  const key = flags.get("key") ?? process.env.FENNEC_MCP_KEY;
  if (!url || !key) throw new Error("Say which instance: FENNEC_MCP_URL and FENNEC_MCP_KEY (or --url and --key), or --companies <file> to plan offline.");
  return connectFennec({ url, key });
}

const progress = (line: string) => process.stderr.write(`  ${line}\n`);

/** Flags that name a file or a folder, read against where the command was started. */
const PATH_FLAGS = ["out", "companies", "report"];

async function main(): Promise<number> {
  const parsed = parseArgs(process.argv.slice(2));
  // Where the person typed the command: npm runs scripts in the package's folder and says where it was started in INIT_CWD.
  const started = process.env.INIT_CWD ?? process.cwd();
  const positional = parsed.positional.map((p) => path.resolve(started, p));
  const flags = new Map([...parsed.flags].map(([k, v]) => [k, PATH_FLAGS.includes(k) ? path.resolve(started, v) : v]));
  const command = parsed.command;
  // Fennec reads a file's text in a worker it finds from its own root (content.ts), so the
  // command works from there whatever folder it was started in; every path above is already absolute.
  process.chdir(path.resolve(__dirname, ".."));
  if (flags.has("help") || !command) {
    console.log(USAGE);
    return command ? 0 : 2;
  }

  if (command === "plan") {
    if (positional.length === 0) throw new Error("Name at least one folder to plan.");
    const companies = flags.get("companies");
    const fennec = companies
      ? offlineFennec(parseCompanyList(JSON.parse(await readFile(companies, "utf8"))), companies)
      : await connect(flags);
    try {
      const plan = await buildPlan(positional, fennec, { progress });
      const out = path.resolve(flags.get("out") ?? ".");
      await mkdir(out, { recursive: true });
      await writeFile(path.join(out, "import-plan.json"), `${JSON.stringify(plan, null, 2)}\n`);
      await writeFile(path.join(out, "import-report.md"), `${renderPlanReport(plan)}\n`);
      console.log(`Wrote ${path.join(out, "import-plan.json")} and ${path.join(out, "import-report.md")}. Nothing was written to Fennec.`);
      return 0;
    } finally {
      await (fennec as { close?: () => Promise<void> }).close?.();
    }
  }

  if (command === "apply") {
    const file = positional[0];
    if (!file) throw new Error("Name the plan to apply: apply <import-plan.json>.");
    const plan = assertPlan(JSON.parse(await readFile(file, "utf8")));
    const fennec = await connect(flags);
    try {
      const result = await applyPlan(plan, fennec, { progress });
      const report = renderApplyReport(result, fennec.against);
      console.log(report);
      const to = flags.get("report");
      if (to) await writeFile(to, `${report}\n`);
      return result.failures > 0 ? 1 : 0;
    } finally {
      await fennec.close?.();
    }
  }

  console.error(USAGE);
  return 2;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error((err as Error).message);
    process.exit(1);
  },
);
