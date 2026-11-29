/**
 * `foxden suite`: the facts every product on a box shares, typed once in /etc/foxden/suite.env.
 *
 * `suite` says, per fact, which products hold it, which are missing it and which disagree with the record.
 * `suite sync` writes the record's value into each product that has none, and recreates what changed. A value a
 * product already holds is never replaced without `--force` (so a box set up by hand keeps booting as it did). The
 * mechanism and why it is a projection and not a compose include: src/suite-record.ts.
 *
 * No value is printed or put in argv: this command's output names keys and products, never what they hold.
 */
import { seedEnv, type SeedOp } from "../env/seed.ts";
import { SUITE_PROJECTED_KEYS, suiteFactKeyFor } from "@codefox/shared/env/suite.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { FsPort } from "../ports/fs.ts";
import type { CommandRunner } from "../ports/runner.ts";
import { productOrRefuse } from "../product.ts";
import {
  readSuiteRecord,
  SUITE_ENV_HEADER,
  SUITE_ENV_PATH,
  SUITE_SECRET_KEYS,
  appName,
  planAdopt,
  conflictSentence,
  contractKeys,
  disagreeingFacts,
  disagreementSentence,
  heldFacts,
  planSuite,
  settingsSummary,
  type FactState,
  type SuitePlan,
  type SuiteProduct,
} from "../suite-record.ts";
import { clackAsk, confirmGate } from "../term/ask.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { emitJson, failJson, help, note } from "../term/json.ts";
import { columns, paint, wrap } from "../term/render.ts";
import { emitHelp, flagFailure, truncateArg, wantsHelp } from "../term/usage.ts";
import type { OperateDeps } from "./deps.ts";
import { valueRefusal } from "./config.ts";
import { installedOn, recreateAll, type Installed } from "./domain.ts";
import { refuseOnLaptop } from "./laptop.ts";
import { withRunnerGuard } from "./runner-failure.ts";
import { readAllStdin } from "../term/stdin.ts";

const USAGE = [
  "foxden suite: usage: foxden suite [sync [--force] | set KEY [value|--stdin] | set --values-stdin | adopt] [--yes] [--dry-run] [--json]",
  "  foxden suite                 the facts the products on this box share, and who holds each",
  "  foxden suite sync            write the shared facts into each product that lacks them; recreate what changed",
  "  foxden suite sync --force    also replace a product's own value that differs from the shared one",
  "  foxden suite set KEY         change one shared fact (a secret is asked masked, or piped with --stdin), then sync",
  "  foxden suite set --values-stdin   several at once, as a JSON object of fact to value on stdin: one sync",
  "  foxden suite adopt           record the values your products already agree on, so they are typed once from now on",
  "",
  `  The shared facts live in ${SUITE_ENV_PATH} (0600): the domain, the Google and Microsoft clients, the email key and`,
  "  sender, the AI key and models, the sign-in domains. A value already in a product's .env is kept.",
].join("\n");

const WORDS: Record<FactState, string> = {
  agrees: "set",
  fills: "will be set",
  conflict: "differs: kept as is",
  "not-used": "-",
  waits: "waits for the other half (RESEND_API_KEY and EMAIL_FROM go together)",
};

export interface SuiteDeps extends OperateDeps {
  /** Test seam for `--stdin` and `--values-stdin`. */
  readStdin?: () => Promise<string>;
}

/** The installed products as the projection reads them. */
export function suiteProducts(installed: readonly Installed[]): SuiteProduct[] {
  return installed.map(({ manifest, env }) => ({
    id: manifest.id,
    name: manifest.name,
    contract: contractKeys(manifest),
    env: Object.fromEntries(env),
    ...(manifest.email?.paired === true ? { mailPaired: true } : {}),
  }));
}

/** Create the record (0600, in a 0700 directory) if it is missing, then set `ops` in it. */
export async function writeSuiteRecord(fs: FsPort, ops: readonly SeedOp[]): Promise<void> {
  if (!(await fs.exists(SUITE_ENV_PATH))) {
    await fs.mkdir(SUITE_ENV_PATH.slice(0, SUITE_ENV_PATH.lastIndexOf("/")), 0o700);
    await fs.writeFileAtomic(SUITE_ENV_PATH, SUITE_ENV_HEADER, 0o600);
  }
  await seedEnv(fs, SUITE_ENV_PATH, ops);
}

/**
 * Record what the installed products already agree on, for `init` to call when it finishes. A fact the record holds
 * is left; a fact the products hold differently is not recorded. Returns the names recorded. Never throws: a record
 * that could not be written must not fail an install that worked.
 */
export async function adoptInstalled(fs: FsPort): Promise<string[]> {
  try {
    const installed = await installedOn(fs);
    const plan = planAdopt(await readSuiteRecord(fs), suiteProducts(installed));
    if (plan.take.length === 0) return [];
    await writeSuiteRecord(fs, plan.take.map((t) => ({ key: t.key, value: t.value })));
    return plan.take.map((t) => t.key);
  } catch {
    return [];
  }
}

export async function run(args: string[], deps: SuiteDeps): Promise<number> {
  return withRunnerGuard("foxden suite", args, deps.caps ?? processCapabilities(args, deps.env ?? {}), () => runSuite(args, deps));
}

async function runSuite(args: string[], deps: SuiteDeps): Promise<number> {
  const env: Env = deps.env ?? {};
  const caps: Capabilities = deps.caps ?? processCapabilities(args, env);
  if (wantsHelp(args)) return emitHelp(args, "suite", USAGE, caps);
  const badFlag = flagFailure("foxden suite", args, caps, { boolean: ["--dry-run", "--force", "--yes", "-y", "--stdin", "--values-stdin"], valued: [], positionals: () => 3 });
  if (badFlag !== null) return badFlag;
  const json = args.includes("--json");
  const product = productOrRefuse(args, caps, env);
  if (!product) return 2;
  const verb = product.rest.find((a) => !a.startsWith("-"));
  if (verb !== undefined && verb !== "sync" && verb !== "show" && verb !== "set" && verb !== "adopt") {
    return failJson(json, `foxden suite: unknown verb "${truncateArg(verb)}": show, sync, set or adopt.\n  → foxden suite --help   what each does`, { caps });
  }
  const refused = refuseOnLaptop({
    command: "foxden suite",
    verb: "shares facts between the products on",
    target: product.target,
    injectedRunner: deps.runner !== undefined,
    json,
    platform: deps.platform ?? caps.platform,
    caps,
    env,
  });
  if (refused !== null) return refused;
  const fs = deps.fs ?? product.target.fs;
  const installed = await installedOn(fs);
  if (installed.length === 0) {
    return failJson(json, "foxden suite: nothing is installed on this box yet.\n  → foxden init   install a product first", { caps, code: 3, extra: { installed: false } });
  }
  const record = await readSuiteRecord(fs);
  const products = suiteProducts(installed);
  const ctx: SyncCtx = { caps, json, fs, runner: deps.runner ?? product.target.runner, deps, host: product.target.host };
  if (verb === "adopt") return adopt(args, products, record, ctx);
  if (verb === "set") return setFact(args, product.rest, installed, products, record, ctx);
  if (verb === "sync") return sync(args, installed, products, record, ctx);
  return show(products, record, caps, json);
}

function rowsOf(plan: SuitePlan) {
  return plan.rows.map((r) => ({ fact: r.fact, product: r.product, key: r.key, state: r.state }));
}

function show(products: readonly SuiteProduct[], record: Record<string, string>, caps: Capabilities, json: boolean): number {
  const plan = planSuite(record, products);
  const held = heldFacts(record);
  const apart = disagreeingFacts(products).filter((d) => !held.includes(d.fact));
  // The same capability model `foxden services` prints, summarised: the two cannot disagree.
  const settings = settingsSummary(products);
  if (json) {
    emitJson({
      settings,
      file: SUITE_ENV_PATH,
      present: Object.keys(record).length > 0,
      facts: held,
      rows: rowsOf(plan),
      conflicts: plan.conflicts.map((c) => ({ fact: c.fact, product: c.product, key: c.key })),
      disagreements: apart.map((d) => ({ fact: d.fact, products: d.groups })),
    });
    return 0;
  }
  const nameOf = appName;
  const lines: string[] = [];
  if (held.length === 0) {
    lines.push(`  ${SUITE_ENV_PATH} holds no shared facts yet.`);
  } else {
    for (const fact of held) {
      const mine = plan.rows.filter((r) => r.fact === fact && r.state !== "not-used");
      lines.push(...columns([[`  ${fact}`, mine.map((r) => `${nameOf(r.product)}: ${WORDS[r.state]}`).join(", ")]], caps.columns));
    }
  }
  if (settings.on.length > 0) lines.push("", `  On: ${settings.on.join(", ")}`);
  for (const o of settings.off) lines.push("", ...wrap(`Off: ${o.label}. ${o.fix}`, Math.max(40, caps.columns - 2)).map((l) => paint(caps, `  ${l}`, "dim")));
  for (const c of plan.conflicts) lines.push("", paint(caps, `  ${conflictSentence(c)}`, "dim"));
  for (const d of apart) lines.push("", paint(caps, `  ${disagreementSentence(d, nameOf)}`, "dim"));
  lines.push(
    "",
    plan.rows.some((r) => r.state === "fills")
      ? "  → foxden suite sync   write the shared facts into the products that lack them"
      : held.length === 0
        ? `  Put a fact in ${SUITE_ENV_PATH} (GOOGLE_CLIENT_ID=…, RESEND_API_KEY=…), then: foxden suite sync`
        : "  Nothing to write: every product that uses a shared fact holds it.",
  );
  help(lines.join("\n"), caps);
  return 0;
}

interface SyncCtx {
  caps: Capabilities;
  json: boolean;
  fs: FsPort;
  runner: CommandRunner;
  deps: SuiteDeps;
  host: string | null;
}

async function sync(
  args: readonly string[],
  installed: readonly Installed[],
  products: readonly SuiteProduct[],
  record: Record<string, string>,
  ctx: SyncCtx,
): Promise<number> {
  const { caps, json, fs } = ctx;
  const force = args.includes("--force");
  const dryRun = args.includes("--dry-run");
  if (heldFacts(record).length === 0) {
    return failJson(json, `foxden suite: ${SUITE_ENV_PATH} holds no shared facts to write.\n  → put GOOGLE_CLIENT_ID=… (or another shared fact) in it, then foxden suite sync`, { caps, code: 3, extra: { changed: false } });
  }
  const plan = planSuite(record, products, { force });
  const changed = installed.filter((p) => plan.ops.has(p.manifest.id));
  if (!json) {
    note("", undefined, caps);
    note(`Shared facts on ${ctx.host ?? "this box"}:`, undefined, caps);
    for (const p of products) {
      const keys = (plan.ops.get(p.id) ?? []).map((o) => o.key);
      if (keys.length > 0) note(`  ${p.name}: will set ${keys.join(", ")}`, undefined, caps);
    }
    for (const c of plan.conflicts) note(paint(caps, `  ${force ? "Replacing: " : ""}${conflictSentence(c)}`, "dim"), undefined, caps);
    if (changed.length > 0) note(paint(caps, "  Each product that changes is recreated, so it is down for a moment.", "dim"), undefined, caps);
  }
  if (dryRun) {
    if (json) emitJson({ dryRun: true, rows: rowsOf(plan), conflicts: plan.conflicts.map((c) => ({ fact: c.fact, product: c.product, key: c.key })) });
    else note("foxden suite: dry run: nothing was changed.", undefined, caps);
    return 0;
  }
  if (changed.length === 0) {
    if (json) emitJson({ changed: false, rows: rowsOf(plan) });
    else note("Nothing to write: every product that uses a shared fact holds it.", undefined, caps);
    return 0;
  }
  if (!caps.yes) {
    const gate = await confirmGate({
      canAsk: caps.interactive && !json,
      ask: ctx.deps.ask ?? clackAsk,
      question: "Write these shared facts?",
      initialValue: true,
      declined: "foxden suite: nothing was changed.",
      json,
      caps,
      refusal: `foxden suite: this would recreate ${changed.map((p) => p.manifest.name).join(", ")} on ${ctx.host ?? "this box"}`,
      extra: { rows: rowsOf(plan) },
    });
    if (gate !== "go") return gate;
  }
  for (const p of changed) await seedEnv(fs, `${p.manifest.installDir}/.env`, plan.ops.get(p.manifest.id)!);
  try {
    await recreateAll(ctx.runner, fs, changed.map((p) => p.manifest));
  } catch (err) {
    return failJson(json, `foxden suite: ${(err as Error).message}.\n  → foxden suite sync   run it again: what is already written is left as it is`, { caps, code: 1, extra: { changed: true } });
  }
  if (json) {
    emitJson({ changed: true, rows: rowsOf(plan) });
    return 0;
  }
  note("", undefined, caps);
  note(`Written to ${changed.map((p) => p.manifest.name).join(", ")}. No value was shown or copied.`, undefined, caps);
  return 0;
}

async function adopt(args: readonly string[], products: readonly SuiteProduct[], record: Record<string, string>, ctx: SyncCtx): Promise<number> {
  const { caps, json, fs } = ctx;
  const plan = planAdopt(record, products);
  const names = plan.take.map((t) => t.key);
  const apart = plan.apart.map((d) => disagreementSentence(d, appName));
  if (args.includes("--dry-run") || plan.take.length === 0) {
    if (json && !args.includes("--dry-run")) emitJson({ changed: false, adopted: [], disagreements: plan.apart.map((d) => ({ fact: d.fact, products: d.groups })) });
    else if (json) emitJson({ dryRun: true, adopt: plan.take.map((t) => ({ fact: t.key, holders: t.holders })), disagreements: plan.apart.map((d) => ({ fact: d.fact, products: d.groups })) });
    else {
      note(plan.take.length === 0 ? "Nothing to adopt: every agreed fact is already in the record." : `Would record: ${names.join(", ")} (in ${SUITE_ENV_PATH}; no product's .env is touched).`, undefined, caps);
      for (const a of apart) note(paint(caps, `  ${a}`, "dim"), undefined, caps);
      if (args.includes("--dry-run")) note("foxden suite: dry run: nothing was changed.", undefined, caps);
    }
    return 0;
  }
  // The earlier record is kept beside the new one, so adopt is undone by moving it back.
  const before = `${SUITE_ENV_PATH}.before-adopt`;
  if (await fs.exists(SUITE_ENV_PATH)) await fs.writeFileAtomic(before, await fs.readFile(SUITE_ENV_PATH), 0o600);
  await writeSuiteRecord(fs, plan.take.map((t) => ({ key: t.key, value: t.value })));
  if (json) {
    emitJson({ changed: true, adopted: names, backup: (await fs.exists(before)) ? before : null, disagreements: plan.apart.map((d) => ({ fact: d.fact, products: d.groups })) });
    return 0;
  }
  note(`Recorded in ${SUITE_ENV_PATH}: ${names.join(", ")}. No product's .env was changed, so nothing restarts.`, undefined, caps);
  if (await fs.exists(before)) note(paint(caps, `  The record as it was: ${before} (move it back to undo).`, "dim"), undefined, caps);
  for (const a of apart) note(paint(caps, `  ${a}`, "dim"), undefined, caps);
  return 0;
}

/** `--values-stdin`: a JSON object of fact to value. Several facts that only make sense together (a client id and its
 * secret) are judged together, recorded together and synced once, so no product is ever recreated on half of a pair. */
function parseValues(text: string): Array<[string, string]> | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return "stdin is not JSON";
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return "stdin is not a JSON object of fact to value";
  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length === 0) return "the object on stdin names no fact";
  const notText = entries.find(([, v]) => typeof v !== "string");
  if (notText) return `${truncateArg(notText[0])} is not text`;
  return entries as Array<[string, string]>;
}

async function setFact(
  args: readonly string[],
  rest: readonly string[],
  installed: readonly Installed[],
  products: readonly SuiteProduct[],
  record: Record<string, string>,
  ctx: SyncCtx,
): Promise<number> {
  const { caps, json, fs } = ctx;
  const readStdin = ctx.deps.readStdin ?? readAllStdin;
  const positional = rest.filter((a) => !a.startsWith("-"));
  const key = positional[1];
  const given = positional[2];
  const many = args.includes("--values-stdin");
  let pairs: Array<[string, string]>;
  if (many) {
    if (key !== undefined || args.includes("--stdin")) {
      return failJson(json, "foxden suite set: --values-stdin names its facts in the object on stdin; give no KEY and no --stdin with it.", { caps, code: 2 });
    }
    const values = parseValues(await readStdin());
    if (typeof values === "string") {
      return failJson(json, `foxden suite set: ${values}.\n  → foxden suite set --values-stdin < facts.json   an object such as {"GOOGLE_CLIENT_ID": "…", "GOOGLE_CLIENT_SECRET": "…"}`, { caps, code: 2 });
    }
    pairs = values;
  } else {
    if (key === undefined || !(SUITE_PROJECTED_KEYS as readonly string[]).includes(key)) {
      return failJson(json, `foxden suite set: ${key === undefined ? "a shared fact is required" : `${truncateArg(key)} is not a shared fact`}.\n  → ${SUITE_PROJECTED_KEYS.join(", ")}`, { caps, code: 2 });
    }
    const secret = SUITE_SECRET_KEYS.has(key);
    if (secret && given !== undefined) {
      return failJson(json, `foxden suite set: ${key} is a secret and must not appear in argv; pipe it: foxden suite set ${key} --stdin`, { caps, code: 2 });
    }
    let value: string;
    if (args.includes("--stdin")) value = (await readStdin()).replace(/\r?\n$/, "");
    else if (given !== undefined) value = given;
    else if (caps.interactive && !json) {
      const ask = ctx.deps.ask ?? clackAsk;
      const answer = secret ? await ask.password({ message: `${key} (a secret, not echoed)` }) : await ask.text({ message: key });
      if (typeof answer === "symbol") return 130;
      value = answer;
    } else {
      return failJson(json, `foxden suite set: a value is required (pipe it with --stdin).`, { caps, code: 2 });
    }
    pairs = [[key, value]];
  }
  // Every fact is judged before any is recorded.
  for (const [fact, value] of pairs) {
    if (!(SUITE_PROJECTED_KEYS as readonly string[]).includes(fact)) {
      return failJson(json, `foxden suite set: ${truncateArg(fact)} is not a shared fact.\n  → ${SUITE_PROJECTED_KEYS.join(", ")}`, { caps, code: 2 });
    }
    if (value.trim() === "") return failJson(json, `foxden suite set: ${fact} is blank; remove the line from ${SUITE_ENV_PATH} to unset it.`, { caps, code: 2 });
    if (/[\r\n]/.test(value)) return failJson(json, `foxden suite set: ${fact} cannot hold a line break; ${SUITE_ENV_PATH} is one KEY=value per line.`, { caps, code: 2 });
    // The same judgement the product's own `config set` makes, for every product that would receive it.
    for (const p of installed) {
      const own = suiteFactKeyFor(p.manifest.id as AppId, fact as (typeof SUITE_PROJECTED_KEYS)[number]);
      const why = products.find((x) => x.id === p.manifest.id)?.contract.has(own) ? valueRefusal(p.manifest, own, value) : null;
      if (why) return failJson(json, `foxden suite set: ${p.manifest.name}: ${why}`, { caps, code: 1 });
    }
  }
  const facts = pairs.map(([fact]) => fact);
  if (args.includes("--dry-run")) {
    if (json) emitJson(many ? { dryRun: true, facts } : { dryRun: true, fact: facts[0] });
    else note(`foxden suite set: dry run: ${facts.join(", ")} would be recorded and synced.`, undefined, caps);
    return 0;
  }
  await writeSuiteRecord(fs, pairs.map(([fact, value]) => ({ key: fact, value })));
  if (!json) note(`${facts.join(", ")} ${facts.length === 1 ? "is" : "are"} recorded in ${SUITE_ENV_PATH}.`, undefined, caps);
  return sync(args, installed, products, { ...record, ...Object.fromEntries(pairs) }, ctx);
}
