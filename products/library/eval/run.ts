/**
 * The agent evaluation (eval/README.md): the golden tasks against Library's MCP server, counted.
 *
 *   npm run eval                                   the scripted driver, checked against the committed baseline
 *   npm run eval -- --record                       the same, recorded as the new baseline
 *   npm run eval -- --driver model                 a real agent loop on the Messages API (ANTHROPIC_API_KEY),
 *                                                  compared with the model baseline
 *   npm run eval -- --task call-note,deck          only those tasks
 *   npm run eval -- --json report.json             also write the whole report
 *
 * Needs DATABASE_URL: a migrated database named for tests (`npm run db:test` prints one); each task writes a new
 * organisation into it. The scripted driver needs nothing else and spends nothing. The model driver's flags:
 * `--model <id or family>` (default "opus": the newest Opus the key serves, read from /v1/models), `--effort`,
 * `--max-tokens <per task>`, `--max-turns <per task>`.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ModelRun } from "./model";

// Before anything reads the environment (env() parses once): nothing is served, so a placeholder origin and secret do.
process.env.BASE_URL ??= "http://127.0.0.1:3480";
process.env.APP_SECRET ??= randomBytes(32).toString("hex");

const BASELINE = path.join(__dirname, "baseline.json");

const red = (s: string) => `\x1b[31m${s}\x1b[0m`;
const green = (s: string) => `\x1b[32m${s}\x1b[0m`;
const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

/** The commit measured: HEAD, marked dirty when Library's files (the baseline aside) differ from it. */
function commit(): string {
  try {
    const head = execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { encoding: "utf8" }).trim();
    const dirty = execFileSync("git", ["status", "--porcelain", "--", ".", ":!eval/baseline.json"], { encoding: "utf8" }).trim();
    return dirty ? `${head}-dirty` : head;
  } catch {
    return "unknown";
  }
}

async function main(): Promise<void> {
  const name = new URL(process.env.DATABASE_URL ?? "postgres://x/").pathname.replace(/^\//, "");
  if (!/(^|_)test($|_)/i.test(name)) throw new Error(`DATABASE_URL must be a migrated database named for tests (each task gets a new organisation in it); it is "${name || "unset"}"`);

  // The gateway's token is the only credential /api/mcp takes: trust a throwaway issuer before anything reads the environment.
  const { trustTestIssuer } = await import("@/lib/test/suite-token");
  const sign = await trustTestIssuer();
  const { measureLinking, TASKS } = await import("./tasks");
  const { seedWorld } = await import("./world");
  const { McpClient, Meter, metered, routePost } = await import("./client");
  const { belowFloor, compare, describe, totals } = await import("./score");
  type TaskScore = import("./score").TaskScore;

  const driver = arg("driver") ?? "scripted";
  if (driver !== "scripted" && driver !== "model") throw new Error('--driver is "scripted" or "model"');
  const only = arg("task")?.split(",");
  const tasks = only ? TASKS.filter((t) => only.includes(t.id)) : TASKS;
  if (only && tasks.length !== only.length) throw new Error(`no such task: ${only.filter((id) => !TASKS.some((t) => t.id === id)).join(", ")}`);

  let model: ModelRun | null = null;
  if (driver === "model") {
    const { modelRunner } = await import("./model");
    model = await modelRunner({ model: arg("model"), maxTokens: arg("max-tokens"), maxTurns: arg("max-turns"), effort: arg("effort") });
    console.log(`The model driver: ${model.label}\n`);
  }

  const scores: Record<string, TaskScore> = {};
  const report: Array<Record<string, unknown>> = [];
  let cost = 0;
  for (const task of tasks) {
    const world = await seedWorld(sign);
    const meter = new Meter();
    const post = metered(await routePost(process.env.BASE_URL!), meter);
    let answer = "";
    let usage: import("./model").ModelUsage | null = null;
    if (model) {
      const r = await model.run(task.prompt(world), post, world.agentToken);
      answer = r.answer;
      usage = r.usage;
      cost += r.usage.cost_usd ?? 0;
    } else {
      const client = new McpClient(post, world.agentToken);
      await client.initialize();
      const t = {
        call: async (tool: string, args: Record<string, unknown> = {}, opts: { deadEndIfRefused?: string } = {}) => {
          const r = await client.call(tool, args);
          if (r.isError && opts.deadEndIfRefused) meter.unusable(opts.deadEndIfRefused);
          return r;
        },
        unusable: (why: string) => meter.unusable(why),
        missing: (what: string) => void meter.missing.push(what),
      };
      answer = (await task.script(t, world)) ?? "";
    }
    const check = await task.check(world, answer);
    const deadEnds = [...meter.deadEnds, ...(check.finished ? [] : [`not finished: ${check.why}`])];
    const score: TaskScore = { calls: meter.calls.length, refusals: meter.refusals, dead_ends: deadEnds.length, finished: check.finished };
    // H18: a task that writes about known pages is measured on its links too.
    if (task.linking) score.linking = await measureLinking(world);
    scores[task.id] = score;
    report.push({ id: task.id, ...score, why: check.why, dead_end_reasons: deadEnds, tool_calls: meter.calls.map((c) => ({ tool: c.tool, args: JSON.stringify(c.args).slice(0, 300), ...(c.refused ? { refused: c.code } : {}), ...(c.deadEnd ? { dead_end: c.deadEnd } : {}) })), ...(usage ? { usage } : {}) });
    console.log(`${check.finished ? green("done") : red("open")}  ${task.id.padEnd(14)} ${describe(score)}`);
    console.log(dim(`      ${check.why}`));
    for (const d of deadEnds) console.log(dim(`      dead end: ${d}`));
  }
  const all = totals(scores);
  console.log(`\nIn all: ${describe(all)} (${all.tasks} tasks)${model ? `, about $${cost.toFixed(2)}` : ""}`);

  const file = (() => {
    try {
      return JSON.parse(readFileSync(BASELINE, "utf8")) as Record<string, any>;
    } catch {
      return {} as Record<string, any>;
    }
  })();
  const section = driver;
  const jsonOut = arg("json");
  if (jsonOut) writeFileSync(jsonOut, `${JSON.stringify({ driver, commit: commit(), ...(model ? { model: model.label } : {}), tasks: report }, null, 2)}\n`);

  if (flag("record")) {
    if (only) throw new Error("--record records every task: run it without --task");
    // The floor is never recorded under: a baseline that leaves pages unlinked would let the habit slip.
    const low = Object.entries(scores).flatMap(([id, sc]) => (belowFloor(sc.linking) ? [`${id}: ${belowFloor(sc.linking)}`] : []));
    if (low.length && driver === "scripted") throw new Error(`below the linking floor, so not recorded: ${low.join("; ")}`);
    file[section] = {
      commit: commit(),
      recorded_at: new Date().toISOString().slice(0, 10),
      ...(model ? { ...model.recordInfo(), cost_usd: Number(cost.toFixed(2)) } : {}),
      tasks: scores,
      total: all,
    };
    writeFileSync(BASELINE, `${JSON.stringify(file, null, 2)}\n`);
    console.log(green(`\nRecorded as the ${section} baseline in eval/baseline.json.`));
    return;
  }

  const base = file[section]?.tasks as Record<string, TaskScore> | undefined;
  if (!base) {
    console.log(`\nNo ${section} baseline is recorded yet: run with --record.`);
    if (driver === "scripted") process.exitCode = 1;
    return;
  }
  const scoped = only ? Object.fromEntries(Object.entries(base).filter(([id]) => only.includes(id))) : base;
  const cmp = compare(scoped, scores);
  console.log(`\nAgainst the ${section} baseline (${file[section].commit}):`);
  for (const v of cmp.verdicts) {
    const line = `${v.id.padEnd(14)} ${v.was ? describe(v.was) : "not recorded"}  ->  ${v.now ? describe(v.now) : "not run"}`;
    console.log(v.verdict === "worse" || v.verdict === "below-floor" || v.verdict === "new" || v.verdict === "gone" ? red(`${v.verdict.padEnd(6)} ${line}`) : v.verdict === "better" ? green(`better ${line}`) : `same   ${line}`);
  }
  if (cmp.verdicts.some((v) => v.verdict === "better")) console.log(green("\nBetter than the baseline: record it (npm run eval -- --record) so the next change has to beat this."));
  // Only the scripted numbers gate: a model's run varies from one night to the next.
  if (cmp.failed && driver === "scripted") {
    console.log(red("\nWorse than the committed baseline. Fix what made an agent's work harder, or, for a task deliberately changed, re-record and say why in the PR."));
    process.exitCode = 1;
  }
}

main()
  .catch((e) => {
    console.error(red(`FAIL  ${e instanceof Error ? e.message : String(e)}`));
    process.exitCode = 1;
  })
  .finally(async () => (await import("@/lib/db/client")).closeDb());
