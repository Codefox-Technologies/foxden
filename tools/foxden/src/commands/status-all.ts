/**
 * `foxden status`: is everything running, backed up and up to date? One look at every app, then only what is wrong, in
 * plain words with what to do about it, and on a terminal the offer to do it. It is what `status`, `doctor` and `checkup`
 * said apart. `--full` is every check as `doctor` draws it; `--json` is the document `status` always was.
 */
import { displayWord, plainName } from "../catalog.ts";
import { lookAt, type AppLook } from "../overview.ts";
import { resolveTarget, serverWords } from "../target.ts";
import { cancelled, clackAsk, type Ask } from "../term/ask.ts";
import type { Capabilities, Env } from "../term/capabilities.ts";
import { ago, sentenceList } from "../term/format.ts";
import { failJson, help, note } from "../term/json.ts";
import { statusLine } from "../term/live.ts";
import { columns, paint, symbol, wrap } from "../term/render.ts";
import { stripEscapes } from "../term/untrusted.ts";
import { emitHelp, flagFailure, wantsHelp } from "../term/usage.ts";
import type { CheckResult } from "./doctor/checks.ts";
import { dispatchFix, runnableFixes } from "./fixit.ts";
import { verdict } from "./home.ts";
import { appsOf, stoppedRun } from "./init/state.ts";
import { refuseOnLaptop } from "./laptop.ts";
import { productFlag } from "./resolve-product.ts";
import { withRunnerGuard } from "./runner-failure.ts";

const NAME = "foxden status";

const HELP = [
  "foxden status: usage: foxden status [app] [--full] [--json]",
  "",
  "Is everything running, backed up and up to date? It looks at every app and at the server, says what is wrong and what to do about it, and offers to do what it can.",
  "",
  "  foxden status                       everything on this server",
  "  foxden status customers             one app",
  "  foxden status --full                every check it makes, by name, with what each one found",
  "",
  "For a script, and to look closer",
  "  --json                              what runs, its version and its health, as one document",
  "  --full --json                       every check, as one document",
  "  --check <name>, --service <name>    one check, or the checks of one service",
  "  --domain <name>                     also check that this name points at the server",
  "  --watch                             one app, drawn again every two seconds until you press q",
  "  --verbose, --fail-only, --no-ip-lookup, --install-dir <dir>",
].join("\n");

/** These are `doctor`'s, which `--full` is. */
const FULL = new Set(["--full", "--check", "--service", "--domain", "--fail-only", "--no-ip-lookup"]);
/** These draw one app the way `status` did before. */
const ONE_APP = new Set(["--watch", "--verbose", "--install-dir"]);

/** What `--full` lists and this leaves out: true, and nothing a person has to do anything about. */
const NOT_A_PROBLEM = new Set(["cgroups-v2", "os-supported", "pkg-manager-known", "init-supported", "libc-known", "container-runtime-present", "mcp-connected", "db-app-role"]);

export interface StatusAllDeps {
  caps: Capabilities;
  env: Env;
  dispatch?: (words: string[]) => Promise<number>;
  ask?: Ask;
  look?: () => Promise<AppLook[]>;
  checks?: () => Promise<CheckResult[]>;
}

export async function run(args: string[], deps: StatusAllDeps): Promise<number> {
  const { caps } = deps;
  if (wantsHelp(args)) return emitHelp(args, "status", HELP, caps);
  if (args.some((a) => FULL.has(a.split("=")[0]!))) return (await import("./doctor.ts")).run(args.filter((a) => a !== "--full"), deps);
  if (caps.json || args.some((a) => ONE_APP.has(a.split("=")[0]!))) return (await import("./status.ts")).run(args, deps);
  const badFlag = flagFailure(NAME, args, caps, { boolean: ["--all"], positionals: 0 });
  if (badFlag !== null) return badFlag;
  return withRunnerGuard(NAME, args, caps, () => everything(args, deps));
}

async function everything(args: string[], deps: StatusAllDeps): Promise<number> {
  const { caps, env } = deps;
  const target = resolveTarget(args, env, caps.platform);
  const refused = refuseOnLaptop({ command: NAME, target, injectedRunner: deps.look !== undefined, caps, env });
  if (refused !== null) return refused;
  const only = productFlag(args) ?? (env.FOXDEN_PRODUCT || undefined);
  const look = async (): Promise<AppLook[]> => (await (deps.look ?? (() => lookAt(target)))()).filter((a) => only === undefined || a.id === only);
  const apps = await pulsing(caps, "looking at your apps", look);
  if (apps.length === 0) {
    return only === undefined
      ? failJson(false, `${NAME}: nothing is installed on this server yet.\n  → foxden install`, { caps, code: 3 })
      : failJson(false, `${NAME}: ${plainName(only)} is not installed on this server.\n  → foxden install ${displayWord(only)}`, { caps, code: 3 });
  }
  help(table(caps, apps), caps);
  const stopped = await stoppedRun(target.fs).catch(() => null);
  if (stopped !== null) {
    help(`  ${verdict(caps, apps, appsOf(stopped))} Until it is, addresses may not open.\n${paint(caps, "    → foxden install   goes on from where it stopped", "dim")}`, caps);
    return 1;
  }

  const checks = await pulsing(caps, "checking everything else", deps.checks ?? (() => everyCheck(args, deps)));
  const problems = checks.filter((c) => c.status !== "pass" && c.advisory !== true && (c.status === "fail" || !NOT_A_PROBLEM.has(c.id)));
  if (problems.length === 0) {
    help(`  ${verdict(caps, apps)}`, caps);
    return apps.some((a) => a.state === "down") ? 1 : 0;
  }
  // What is broken first, and one line for a thing several apps share.
  const broken = problems.filter((c) => c.status === "fail");
  for (const p of together([...broken, ...problems.filter((c) => c.status !== "fail")])) help(problemLines(caps, p).join("\n"), caps);
  const code = broken.length > 0 ? 1 : 0;

  const fixes = [...new Map(runnableFixes(problems).map((f) => [f.argv.join(" "), f])).values()];
  if (fixes.length === 0 || !caps.interactive || deps.dispatch === undefined) return code;
  note("", undefined, caps);
  const go = await (deps.ask ?? clackAsk).confirm({ message: `foxden can try this now: ${fixes.map((f) => `foxden ${f.argv.join(" ")}`).join(", then ")}. Do it?`, initialValue: true });
  if (cancelled(go) || !go) return code;
  const { COMMAND_NAMES } = await import("../main-names.ts");
  for (const step of fixes) {
    note("", undefined, caps);
    const ran = await dispatchFix(step, COMMAND_NAMES, (name, words) => deps.dispatch!([name, ...words, "--yes", ...serverWords(args)]));
    if (!ran.ok) note(`foxden ${step.argv.join(" ")} was not run: ${ran.why}`, "error", caps);
  }
  note("", undefined, caps);
  const after = await pulsing(caps, "looking again", look);
  help(`  ${verdict(caps, after)}`, caps);
  return after.some((a) => a.state === "down") ? 1 : 0;
}

function table(caps: Capabilities, apps: readonly AppLook[]): string {
  const states = { running: ["running", "ok"], starting: ["starting", "warn"], down: ["not running", "error"] } as const;
  const rows = apps.map((a) => {
    const [word, role] = states[a.state];
    return [`  ${a.name}`, paint(caps, word, role), a.address === null ? "" : paint(caps, a.address, "url"), paint(caps, a.backupAgeMs === null ? "no backup yet" : `backed up ${ago(a.backupAgeMs)}`, "dim")];
  });
  return `${columns(rows, caps.columns).join("\n")}\n`;
}

/** Every check `doctor` makes, read as its document. */
async function everyCheck(args: string[], deps: StatusAllDeps): Promise<CheckResult[]> {
  const docs: unknown[] = [];
  await (await import("./doctor.ts")).run([...args.filter((a) => a !== "--all"), "--json"], {
    env: deps.env,
    caps: { ...deps.caps, json: true, quiet: true, interactive: false },
    quiet: true,
    emit: (doc) => void docs.push(doc),
  });
  return ((docs[0] as { checks?: CheckResult[] } | undefined)?.checks ?? []);
}

interface Problem {
  check: CheckResult;
  apps: string[];
}

/** One entry per thing wrong: the same check with the same advice for several apps is one, naming them. */
function together(checks: readonly CheckResult[]): Problem[] {
  const out = new Map<string, Problem>();
  for (const check of checks) {
    const key = `${check.id}\0${check.product === undefined ? check.observed : (check.fix ?? "")}`;
    const seen = out.get(key);
    const name = check.product === undefined ? [] : [plainName(check.product)];
    if (seen) seen.apps.push(...name);
    else out.set(key, { check, apps: name });
  }
  return [...out.values()];
}

function problemLines(caps: Capabilities, { check, apps }: Problem): string[] {
  const mark = check.status === "fail" ? paint(caps, symbol(caps, "fail"), "error") : paint(caps, symbol(caps, "warn"), "warn");
  const width = Math.max(40, caps.columns - 4);
  // A check says what it saw of one app without naming it; several with the same trouble are named together.
  const observed = stripEscapes(check.observed);
  const said = apps.length === 0 || apps.some((a) => observed.includes(a)) ? observed : `${sentenceList(apps)}: ${observed}`;
  const [first = "", ...more] = wrap(said.charAt(0).toUpperCase() + said.slice(1), width);
  return [
    `  ${mark} ${first}`,
    ...more.map((l) => `    ${l}`),
    ...(check.fix ? wrap(stripEscapes(check.fix), width).map((l) => paint(caps, `    ${l}`, "dim")) : []),
  ];
}

async function pulsing<T>(caps: Capabilities, label: string, work: () => Promise<T>): Promise<T> {
  const pulse = statusLine(caps, label, {});
  try {
    return await work();
  } finally {
    pulse.stop();
  }
}
