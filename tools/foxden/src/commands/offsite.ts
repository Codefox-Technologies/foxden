/**
 * `foxden backup offsite`: where a copy of every backup goes, set from typed fields.
 *
 *   backup offsite          the destination (provider and bucket, never a key) and which products send to it
 *   backup offsite set      write the remote, check that rclone can list the bucket, point each product at it
 *   backup offsite check    whether rclone can list the destination; reads, writes nothing
 *   backup offsite sync     point a product that has no destination at the one already set
 *   backup offsite clear    remove the remote and each product's pointer to it
 *
 * `set` is the typed door to `BACKUP_RCLONE_REMOTE` (`src/offsite.ts` says why it is typed). It lists the bucket
 * with the new keys BEFORE it changes anything, from a scratch config that is removed again, so a destination that
 * cannot be reached never becomes the destination. A destination an operator set by hand is kept unless `--force`.
 * Nothing restarts: every product's backup script reads its `.env` each time it runs.
 *
 * The key pair never rides argv and is never printed: it is asked for on a terminal (the secret masked) or read
 * from stdin as one JSON object (`--keys-stdin`). Every side effect crosses the runner or the box's `FsPort`.
 */
import { seedEnv, writeEnv } from "../env/seed.ts";
import {
  bucketRoot,
  destinationFor,
  copyFailureReason,
  offsiteKeys,
  offsiteTarget,
  OFFSITE_ENV_KEY,
  OFFSITE_RECORD_PATH,
  OFFSITE_REMOTE,
  parseRecord,
  RCLONE_CONFIG_DIR,
  RCLONE_CONFIG_PATH,
  rcloneSection,
  readDestination,
  remoteTypes,
  withSection,
  type OffsiteKeys,
  type OffsiteTarget,
} from "../offsite.ts";
import type { FsPort } from "../ports/fs.ts";
import { isMissingExecutable, type CommandRunner } from "../ports/runner.ts";
import { productOrRefuse } from "../product.ts";
import { contractKeys } from "../suite-record.ts";
import { cancelled, clackAsk, confirmGate } from "../term/ask.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { emitJson, failJson, help, note } from "../term/json.ts";
import { columns, paint } from "../term/render.ts";
import { readAllStdin } from "../term/stdin.ts";
import { stripEscapes } from "../term/untrusted.ts";
import { emitHelp, flagFailure, truncateArg, wantsHelp } from "../term/usage.ts";
import type { OperateDeps } from "./deps.ts";
import { installedOn, type Installed } from "./domain.ts";
import { refuseOnLaptop } from "./laptop.ts";
import { withRunnerGuard } from "./runner-failure.ts";

const NAME = "foxden backup offsite";

const USAGE = [
  `${NAME}: usage: foxden backup offsite [set | check | sync | clear] [--yes] [--dry-run] [--json]`,
  "  foxden backup offsite         where a copy of every backup goes, and which products send to it",
  "  foxden backup offsite set --provider s3|b2 --bucket <name> [--prefix <path>] [--endpoint https://…] [--region <r>]",
  "                                [--keys-stdin] [--force] [--no-check]",
  "                                write the destination, check rclone can list the bucket, point every product at it",
  "  foxden backup offsite check   whether rclone can list the destination now (reads; writes nothing)",
  "  foxden backup offsite sync    point a product with no destination at the one already set",
  "  foxden backup offsite clear   remove the destination and each product's pointer to it",
  "",
  "  The key pair is asked for on a terminal, or piped as one JSON object with --keys-stdin:",
  '    {"accessKeyId": "…", "secretAccessKey": "…"}   (for b2: the keyID and the applicationKey)',
  "  s3 is Amazon S3, or with --endpoint any service that speaks it (R2, Wasabi, MinIO); b2 is Backblaze B2.",
  `  Each product's copies go to ${OFFSITE_REMOTE}:<bucket>/<prefix>/<product>. Only archives encrypted with this`,
  "  box's backup passphrase are sent. A destination you set by hand is kept unless you pass --force.",
  "  --dry-run with set runs the check and changes nothing; --no-check sets it without listing the bucket.",
].join("\n");

const VALUED = ["--provider", "--bucket", "--prefix", "--endpoint", "--region"] as const;
/** The scratch config a check lists from. Beside the real one, so it is as private; removed whatever happens. */
const SCRATCH_CONFIG = `${RCLONE_CONFIG_DIR}/.foxden-offsite-check.conf`;
const CHECK_TIMEOUT_MS = 90_000;

export interface OffsiteDeps extends OperateDeps {
  /** Test seam for `--keys-stdin`. */
  readStdin?: () => Promise<string>;
}

export async function run(args: string[], deps: OffsiteDeps): Promise<number> {
  return withRunnerGuard(NAME, args, deps.caps ?? processCapabilities(args, deps.env ?? {}), () => runOffsite(args, deps));
}

interface Ctx {
  caps: Capabilities;
  json: boolean;
  fs: FsPort;
  runner: CommandRunner;
  deps: OffsiteDeps;
  host: string | null;
  args: readonly string[];
  installed: readonly Installed[];
}

function flagValue(args: readonly string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

async function runOffsite(args: string[], deps: OffsiteDeps): Promise<number> {
  const env: Env = deps.env ?? {};
  const caps: Capabilities = deps.caps ?? processCapabilities(args, env);
  if (wantsHelp(args)) return emitHelp(args, "backup offsite", USAGE, caps);
  const badFlag = flagFailure(NAME, args, caps, {
    boolean: ["--dry-run", "--yes", "-y", "--force", "--no-check", "--keys-stdin"],
    valued: [...VALUED],
    positionals: () => 1,
  });
  if (badFlag !== null) return badFlag;
  const json = args.includes("--json");
  const product = productOrRefuse(args, caps, env);
  if (!product) return 2;
  const verb = product.rest.find((a, i) => !a.startsWith("-") && !(VALUED as readonly string[]).includes(product.rest[i - 1] ?? ""));
  if (verb !== undefined && !["show", "set", "check", "sync", "clear"].includes(verb)) {
    return failJson(json, `${NAME}: unknown verb "${truncateArg(verb)}": set, check, sync or clear.\n  → foxden backup offsite --help   what each does`, { caps });
  }
  const refused = refuseOnLaptop({
    command: NAME,
    verb: "sets the off-site copy of the backups on",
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
    return failJson(json, `${NAME}: nothing is installed on this box yet.\n  → foxden init   install a product first`, { caps, code: 3, extra: { installed: false } });
  }
  const ctx: Ctx = { caps, json, fs, runner: deps.runner ?? product.target.runner, deps, host: product.target.host, args, installed };
  if (verb === "set") return set(ctx);
  if (verb === "check") return check(ctx);
  if (verb === "sync") return sync(ctx);
  if (verb === "clear") return clear(ctx);
  return show(ctx);
}

const readOr = async (fs: FsPort, path: string): Promise<string | null> => ((await fs.exists(path)) ? fs.readFile(path) : null);

interface ProductRow {
  id: string;
  name: string;
  /** `managed`: sends to foxden's remote. `own`: a destination set by hand. `none`: nowhere. */
  state: "managed" | "own" | "none";
  remote: string | null;
  provider: string | null;
  bucket: string | null;
}

interface State {
  /** What `set` recorded, or null. */
  target: OffsiteTarget | null;
  /** Root's rclone config holds the remote's keys. */
  credentials: boolean;
  config: string;
  products: ProductRow[];
}

/** The products whose backup script reads an off-site destination at all. */
const senders = (installed: readonly Installed[]): Installed[] => installed.filter((p) => contractKeys(p.manifest).has(OFFSITE_ENV_KEY));

async function readState(ctx: Pick<Ctx, "fs" | "installed">): Promise<State> {
  const config = (await readOr(ctx.fs, RCLONE_CONFIG_PATH)) ?? "";
  const types = remoteTypes(config);
  const target = parseRecord(await readOr(ctx.fs, OFFSITE_RECORD_PATH));
  const products = senders(ctx.installed).map(({ manifest, env }): ProductRow => {
    const seen = readDestination(env.get(OFFSITE_ENV_KEY));
    const managed = seen.remote === OFFSITE_REMOTE;
    return {
      id: manifest.id,
      name: manifest.name,
      state: !seen.set ? "none" : managed ? "managed" : "own",
      remote: seen.remote,
      // A remote of foxden's is what was recorded; an operator's own is whatever rclone calls its type.
      provider: seen.remote === null ? null : managed ? (target?.provider ?? types.get(OFFSITE_REMOTE) ?? null) : (types.get(seen.remote) ?? null),
      bucket: seen.bucket,
    };
  });
  return { target, credentials: types.has(OFFSITE_REMOTE), config, products };
}

function remoteJson(target: OffsiteTarget | null): Record<string, unknown> | null {
  return target === null ? null : { name: OFFSITE_REMOTE, provider: target.provider, bucket: target.bucket, prefix: target.prefix, endpoint: target.endpoint, region: target.region };
}

function stateJson(s: State): Record<string, unknown> {
  return { configured: s.target !== null && s.credentials, remote: s.credentials ? remoteJson(s.target) : null, products: s.products };
}

const WORDS: Record<ProductRow["state"], string> = { managed: "copied there", own: "its own destination, set by hand", none: "not copied off this box" };

async function show(ctx: Ctx): Promise<number> {
  const s = await readState(ctx);
  if (ctx.json) {
    emitJson(stateJson(s));
    return 0;
  }
  const configured = s.target !== null && s.credentials;
  const lines = [
    configured
      ? `  A copy of every backup goes to ${paint(ctx.caps, where(s.target!), "heading")} (${s.target!.provider}${s.target!.endpoint ? `, ${s.target!.endpoint}` : ""}).`
      : "  No off-site destination is set here: a lost server is a lost backup.",
    "",
    ...columns(s.products.map((p) => [`  ${p.name}`, WORDS[p.state]]), ctx.caps.columns),
    "",
    configured
      ? s.products.some((p) => p.state === "none")
        ? "  → foxden backup offsite sync   point the products that are not copied at it"
        : "  → foxden backup offsite check   whether rclone can list it now"
      : "  → foxden backup offsite set --provider s3 --bucket <name>   set one (the keys are asked for)",
  ];
  help(lines.join("\n"), ctx.caps);
  return 0;
}

function where(target: OffsiteTarget): string {
  return `${target.bucket}${target.prefix ? `/${target.prefix}` : ""}`;
}

/** Lists the bucket's root with `config`, and says whether it answered. Reads only. `why` is the reason in plain
 * words (it is what Admin's console shows a person); `said` is rclone's own last line, for a terminal, with every
 * escape and both keys taken out. */
async function listBucket(runner: CommandRunner, config: string, target: OffsiteTarget, keys: OffsiteKeys | null): Promise<{ ok: true } | { ok: false; why: string; said: string }> {
  let result;
  try {
    result = await runner.run(
      ["rclone", "lsf", "--config", config, "--max-depth", "1", "--contimeout", "15s", "--timeout", "30s", "--retries", "1", "--low-level-retries", "2", bucketRoot(target)],
      { timeoutMs: CHECK_TIMEOUT_MS },
    );
  } catch (err) {
    if (isMissingExecutable(err)) return { ok: false, why: "rclone is not installed on the box (apt-get install rclone)", said: "" };
    throw err;
  }
  if (result.code === 0) return { ok: true };
  let said = stripEscapes(result.stderr).replace(/\u001b\[[0-9;]*m/g, "").trim().split("\n").filter((l) => l.trim() !== "").slice(-1)[0] ?? "";
  for (const secret of keys === null ? [] : [keys.secretAccessKey, keys.accessKeyId]) said = said.split(secret).join("(hidden)");
  const why = result.code === 3 ? "the bucket was not found with these keys" : copyFailureReason(said, "the storage would not list it");
  return { ok: false, why, said: said.slice(0, 300) };
}

/** rclone's own line under a refused listing, on a terminal only: the document carries the reason, not this. */
function sayRclone(ctx: Pick<Ctx, "caps" | "json">, said: string): void {
  if (!ctx.json && said !== "") note(paint(ctx.caps, `  rclone said: ${said}`, "dim"), undefined, ctx.caps);
}

async function check(ctx: Ctx): Promise<number> {
  const { caps, json } = ctx;
  const s = await readState(ctx);
  if (s.target === null || !s.credentials) {
    return failJson(json, `${NAME}: no off-site destination is set, so there is nothing to check.\n  → foxden backup offsite set --provider s3 --bucket <name>`, { caps, code: 3, extra: { configured: false } });
  }
  const listed = await listBucket(ctx.runner, RCLONE_CONFIG_PATH, s.target, null);
  if (!listed.ok) {
    sayRclone(ctx, listed.said);
    return failJson(json, `${NAME}: ${where(s.target)} cannot be listed: ${listed.why}.\n  → foxden backup offsite set   give the keys again, or another bucket`, {
      caps,
      code: 1,
      extra: { remote: remoteJson(s.target), listed: false },
    });
  }
  if (json) emitJson({ remote: remoteJson(s.target), listed: true });
  else note("The off-site copy is reachable.", undefined, caps);
  return 0;
}

interface Pointer {
  id: string;
  name: string;
  /** `set`: pointed now. `already`: it was. `kept`: it has a destination set by hand, left as it is. */
  state: "set" | "already" | "kept";
}

function planPointers(installed: readonly Installed[], target: OffsiteTarget, force: boolean): { rows: Pointer[]; write: Installed[] } {
  const rows: Pointer[] = [];
  const write: Installed[] = [];
  for (const p of senders(installed)) {
    const seen = readDestination(p.env.get(OFFSITE_ENV_KEY));
    const want = destinationFor(target, p.manifest.id);
    const held = (p.env.get(OFFSITE_ENV_KEY) ?? "").trim();
    if (held === want) rows.push({ id: p.manifest.id, name: p.manifest.name, state: "already" });
    // A destination that is not foxden's was set by an operator: theirs, until they say otherwise.
    else if (seen.set && seen.remote !== OFFSITE_REMOTE && !force) rows.push({ id: p.manifest.id, name: p.manifest.name, state: "kept" });
    else {
      rows.push({ id: p.manifest.id, name: p.manifest.name, state: "set" });
      write.push(p);
    }
  }
  return { rows, write };
}

async function point(fs: FsPort, write: readonly Installed[], target: OffsiteTarget): Promise<void> {
  for (const p of write) await seedEnv(fs, `${p.manifest.installDir}/.env`, [{ key: OFFSITE_ENV_KEY, value: destinationFor(target, p.manifest.id) }]);
}

function sayPointers(ctx: Ctx, rows: readonly Pointer[]): void {
  const word = { set: "will be copied there", already: "already copied there", kept: "keeps the destination set by hand (--force replaces it)" };
  // Every product in the same state is one line; products are named only where the states differ.
  if (rows.length > 1 && rows.every((r) => r.state === rows[0]!.state)) {
    note(`  Every product: ${word[rows[0]!.state]}`, undefined, ctx.caps);
    return;
  }
  for (const r of rows) note(`  ${r.name}: ${word[r.state]}`, undefined, ctx.caps);
}

/** The key pair: one JSON object on stdin, or asked on a terminal. Never a flag. */
async function readKeys(ctx: Ctx): Promise<{ keys: OffsiteKeys } | { error: string } | { cancelled: true }> {
  if (ctx.args.includes("--keys-stdin")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await (ctx.deps.readStdin ?? readAllStdin)());
    } catch {
      return { error: 'stdin is not JSON; --keys-stdin reads {"accessKeyId": "…", "secretAccessKey": "…"}' };
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return { error: "stdin is not a JSON object of accessKeyId and secretAccessKey" };
    return offsiteKeys(parsed as Record<string, unknown>);
  }
  if (!ctx.caps.interactive || ctx.json) return { error: 'the key pair is required: pipe {"accessKeyId": "…", "secretAccessKey": "…"} with --keys-stdin' };
  const ask = ctx.deps.ask ?? clackAsk;
  const id = await ask.text({ message: "Key id (for B2: the keyID)" });
  if (cancelled(id)) return { cancelled: true };
  const secret = await ask.password({ message: "Key secret (for B2: the applicationKey; it is not shown)" });
  if (cancelled(secret)) return { cancelled: true };
  return offsiteKeys({ accessKeyId: id, secretAccessKey: secret });
}

async function set(ctx: Ctx): Promise<number> {
  const { caps, json, fs, runner, args } = ctx;
  const where_ = ctx.host ?? "this box";
  const dryRun = args.includes("--dry-run");
  const force = args.includes("--force");
  const judged = offsiteTarget({
    provider: flagValue(args, "--provider"),
    bucket: flagValue(args, "--bucket"),
    prefix: flagValue(args, "--prefix"),
    endpoint: flagValue(args, "--endpoint"),
    region: flagValue(args, "--region"),
  });
  if ("error" in judged) return failJson(json, `${NAME}: ${judged.error}.\n  → foxden backup offsite --help   every field`, { caps });
  const { target } = judged;
  const read = await readKeys(ctx);
  if ("cancelled" in read) return 130;
  if ("error" in read) return failJson(json, `${NAME}: ${read.error}.`, { caps });
  const { keys } = read;

  // Listed before anything is changed, from a scratch config holding only the new remote: a destination that cannot
  // be reached never becomes where the backups go, and a failed check leaves the box exactly as it was.
  let checked: { ran: boolean; ok: boolean } = { ran: false, ok: true };
  if (!args.includes("--no-check")) {
    await fs.mkdir(RCLONE_CONFIG_DIR, 0o700);
    await fs.writeFileAtomic(SCRATCH_CONFIG, rcloneSection(target, keys), 0o600);
    let listed: Awaited<ReturnType<typeof listBucket>>;
    try {
      listed = await listBucket(runner, SCRATCH_CONFIG, target, keys);
    } finally {
      await fs.unlink(SCRATCH_CONFIG);
    }
    if (!listed.ok) {
      sayRclone(ctx, listed.said);
      return failJson(json, `${NAME}: ${where(target)} cannot be listed with these keys: ${listed.why}. Nothing was changed.\n  → check the bucket's name, the endpoint and the keys, then run it again`, {
        caps,
        code: 1,
        extra: { changed: false, remote: remoteJson(target), check: { ran: true, ok: false } },
      });
    }
    checked = { ran: true, ok: true };
  }

  const pointers = planPointers(ctx.installed, target, force);
  const doc = { remote: remoteJson(target), check: checked, products: pointers.rows };
  if (!json) {
    note("", undefined, caps);
    note(`Copy every backup on ${where_} to ${paint(caps, where(target), "heading")} (${target.provider}):`, undefined, caps);
    sayPointers(ctx, pointers.rows);
    note(paint(caps, checked.ran ? "  rclone listed the bucket with these keys." : "  The bucket was not listed (--no-check).", "dim"), undefined, caps);
    note(paint(caps, "  Only archives encrypted with this box's backup passphrase are sent. Nothing restarts.", "dim"), undefined, caps);
  }
  if (dryRun) {
    if (json) emitJson({ dryRun: true, ...doc });
    else note(`${NAME}: dry run: nothing was changed.`, undefined, caps);
    return 0;
  }
  if (!caps.yes) {
    const gate = await confirmGate({
      canAsk: caps.interactive && !json,
      ask: ctx.deps.ask ?? clackAsk,
      question: "Send the copies there?",
      initialValue: true,
      declined: `${NAME}: nothing was changed.`,
      json,
      caps,
      refusal: `${NAME}: this sends a copy of every backup on ${where_} to ${where(target)}`,
      extra: doc,
    });
    if (gate !== "go") return gate;
  }
  // The keys, then the record, then the pointers: a run that stops half way leaves a remote nothing points at.
  await fs.mkdir(RCLONE_CONFIG_DIR, 0o700);
  const before = (await readOr(fs, RCLONE_CONFIG_PATH)) ?? "";
  await fs.writeFileAtomic(RCLONE_CONFIG_PATH, withSection(before, OFFSITE_REMOTE, rcloneSection(target, keys)), 0o600);
  await fs.mkdir(OFFSITE_RECORD_PATH.slice(0, OFFSITE_RECORD_PATH.lastIndexOf("/")), 0o700);
  await fs.writeFileAtomic(OFFSITE_RECORD_PATH, `${JSON.stringify(target, null, 2)}\n`, 0o600);
  await point(fs, pointers.write, target);
  if (json) {
    emitJson({ changed: true, ...doc });
    return 0;
  }
  note("", undefined, caps);
  note(`Set. From the next backup, a copy goes to ${where(target)}; the keys were not shown or copied anywhere else.`, undefined, caps);
  note("  → foxden backup --now   take one now, and see it arrive", undefined, caps);
  return 0;
}

async function sync(ctx: Ctx): Promise<number> {
  const { caps, json, fs } = ctx;
  const s = await readState(ctx);
  if (s.target === null || !s.credentials) {
    return failJson(json, `${NAME}: no off-site destination is set, so there is nowhere to point a product.\n  → foxden backup offsite set --provider s3 --bucket <name>`, { caps, code: 3, extra: { configured: false } });
  }
  const pointers = planPointers(ctx.installed, s.target, ctx.args.includes("--force"));
  const doc = { remote: remoteJson(s.target), products: pointers.rows };
  if (ctx.args.includes("--dry-run") || pointers.write.length === 0) {
    if (json) emitJson(ctx.args.includes("--dry-run") ? { dryRun: true, ...doc } : { changed: false, ...doc });
    else {
      sayPointers(ctx, pointers.rows);
      note(pointers.write.length === 0 ? "Nothing to change." : `${NAME}: dry run: nothing was changed.`, undefined, caps);
    }
    return 0;
  }
  await point(fs, pointers.write, s.target);
  if (json) emitJson({ changed: true, ...doc });
  else {
    sayPointers(ctx, pointers.rows);
    note(`Pointed ${pointers.write.map((p) => p.manifest.name).join(", ")} at ${where(s.target)}. Nothing restarts.`, undefined, caps);
  }
  return 0;
}

async function clear(ctx: Ctx): Promise<number> {
  const { caps, json, fs } = ctx;
  const where_ = ctx.host ?? "this box";
  const s = await readState(ctx);
  const managed = senders(ctx.installed).filter((p) => readDestination(p.env.get(OFFSITE_ENV_KEY)).remote === OFFSITE_REMOTE);
  const rows = s.products.map((p) => ({ id: p.id, name: p.name, state: p.state === "managed" ? "cleared" : p.state === "own" ? "kept" : "none" }));
  if (!s.credentials && s.target === null && managed.length === 0) {
    if (json) emitJson({ changed: false, products: rows });
    else note(`Nothing to clear: foxden set no off-site destination on ${where_}.`, undefined, caps);
    return 0;
  }
  if (!json) {
    note("", undefined, caps);
    note(`Stop copying backups off ${where_}:`, undefined, caps);
    for (const p of managed) note(`  ${p.manifest.name}: no longer copied`, undefined, caps);
    for (const r of rows.filter((x) => x.state === "kept")) note(`  ${r.name}: keeps the destination set by hand`, undefined, caps);
    note(paint(caps, "  The copies already in the bucket stay there. From then on a lost server is a lost backup.", "dim"), undefined, caps);
  }
  if (ctx.args.includes("--dry-run")) {
    if (json) emitJson({ dryRun: true, products: rows });
    else note(`${NAME}: dry run: nothing was changed.`, undefined, caps);
    return 0;
  }
  if (!caps.yes) {
    const gate = await confirmGate({
      canAsk: caps.interactive && !json,
      ask: ctx.deps.ask ?? clackAsk,
      question: "Stop the copies?",
      initialValue: false,
      declined: `${NAME}: nothing was changed.`,
      json,
      caps,
      refusal: `${NAME}: this stops the off-site copy of every backup on ${where_}`,
      extra: { products: rows },
    });
    if (gate !== "go") return gate;
  }
  // The pointers first: a product must never be left pointing at a remote that is gone, which fails its backup.
  for (const p of managed) await writeEnv(fs, `${p.manifest.installDir}/.env`, [], [OFFSITE_ENV_KEY]);
  if (s.credentials) {
    const next = withSection(s.config, OFFSITE_REMOTE, null);
    if (next === "") await fs.unlink(RCLONE_CONFIG_PATH);
    else await fs.writeFileAtomic(RCLONE_CONFIG_PATH, next, 0o600);
  }
  await fs.unlink(OFFSITE_RECORD_PATH);
  if (json) {
    emitJson({ changed: true, products: rows });
    return 0;
  }
  note("", undefined, caps);
  note(`Cleared. Backups on ${where_} stay on it; the keys are gone from its rclone config.`, undefined, caps);
  return 0;
}
