/**
 * `foxden db`: each product's Postgres: its own `db` service, or its database on the box's one server when its .env names
 * BOX_POSTGRES (read through `docker exec` of that server, as the owner). Two verbs:
 *
 *   `db status`   read-only, per installed product: the server's major, the data directory's PG_VERSION, the compose
 *                 file's db image and its major, whether the app logs in as a superuser, whether the restore drill
 *                 follows the compose image. The rows are doctor's (`db-major`, `db-app-superuser`, `db-drill-image`),
 *                 drawn with what each was judged from.
 *   `db upgrade`  the box's `deploy/pg-major-upgrade.sh` (M0a.6), dry run by default; `--apply` moves the data to the
 *                 compose file's major, `--rollback` puts the held copy back. Owns no upgrade logic: the script is the
 *                 procedure, foxden confirms, stages the script if the box lacks it, and runs it.
 *
 * No inherited stdio: the script runs through the CommandRunner with `--yes` once foxden has confirmed, and its
 * progress reaches the operator line by line through `onOutput`, past the untrusted-output filter. So this file is
 * not in security-check.sh check 6's reviewed set, and must never need to be.
 */
import { displayWord } from "../catalog.ts";
import type { Manifest } from "../manifest/schema.ts";
import type { FsPort } from "../ports/fs.ts";
import { QUICK_TIMEOUT_MS, type CommandRunner } from "../ports/runner.ts";
import { productOrRefuse } from "../product.ts";
import {
  embeddedUpgradeScript,
  PG_UPGRADE_PRODUCTS,
  PG_UPGRADE_SCRIPT,
  boxServerOf,
  readDbFacts,
  type DbFacts,
} from "../stack/postgres.ts";
import { BOX_SCRIPT } from "../stack/box-postgres.ts";
import { clackAsk, confirmGate } from "../term/ask.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { emitJson, failJson, note } from "../term/json.ts";
import { motion } from "../term/motion.ts";
import { paint, symbol } from "../term/render.ts";
import { playSettle } from "../term/settle.ts";
import { defaultStreams } from "../term/streams.ts";
import { escapeFilter, stripEscapes } from "../term/untrusted.ts";
import { flagFailure, truncateArg } from "../term/usage.ts";
import { checkBoxPostgres, checkDbAppSuperuser, checkDbDrillImage, checkDbMajor, type CheckResult } from "./doctor/checks.ts";
import type { Facts } from "./doctor/facts.ts";
import type { OperateDeps } from "./deps.ts";
import { refuseOnLaptop } from "./laptop.ts";
import { notInstalledRefusal, productFlag, resolveProduct, resolveProducts, rootedAt } from "./resolve-product.ts";
import { withRunnerGuard } from "./runner-failure.ts";

/** How long the script may run: a dry run fingerprints the live database; an apply dumps, copies and restores it. */
const DRY_RUN_TIMEOUT_MS = 15 * 60_000;
const APPLY_TIMEOUT_MS = 3 * 60 * 60_000;

export interface DbDeps extends OperateDeps {
  /** Where the script's streamed lines and the settle go; stderr by default. */
  writeErr?: (s: string) => void;
  /** Clock seam for the elapsed time in the verdict. */
  now?: () => number;
}

type Verb = "status" | "upgrade";
type Mode = "dry-run" | "apply" | "rollback";

interface Parsed {
  verb: Verb | null;
  /** A word that is not a verb, echoed in the refusal. */
  unknown?: string;
  mode: Mode;
  /** --apply and --rollback together. */
  conflict: boolean;
  installDir?: string;
  json: boolean;
  yes: boolean;
}

function parse(rest: readonly string[]): Parsed {
  const parsed: Parsed = { verb: null, mode: "dry-run", conflict: false, json: false, yes: false };
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === "--apply" || arg === "--rollback") {
      const mode = arg === "--apply" ? "apply" : "rollback";
      if (parsed.mode !== "dry-run" && parsed.mode !== mode) parsed.conflict = true;
      parsed.mode = mode;
    } else if (arg === "--install-dir") parsed.installDir = rest[++i];
    else if (arg === "--json") parsed.json = true;
    else if (arg === "--yes" || arg === "-y") parsed.yes = true;
    else if (!arg.startsWith("-") && parsed.verb === null && parsed.unknown === undefined) {
      if (arg === "status" || arg === "upgrade") parsed.verb = arg;
      else parsed.unknown = arg;
    }
  }
  return parsed;
}

export async function run(args: string[], deps: DbDeps): Promise<number> {
  return withRunnerGuard("foxden db", args, deps.caps ?? processCapabilities(args, deps.env ?? {}), () => runDb(args, deps));
}

async function runDb(args: string[], deps: DbDeps): Promise<number> {
  const env: Env = deps.env ?? {};
  const caps: Capabilities = deps.caps ?? processCapabilities(args, env);
  const badFlag = flagFailure("foxden db", args, caps, {
    boolean: ["--apply", "--rollback"],
    valued: ["--install-dir"],
    positionals: 1,
  });
  if (badFlag !== null) return badFlag;
  const product = productOrRefuse(args, caps, env);
  if (!product) return 2;
  const parsed = parse(product.rest);
  if (parsed.unknown !== undefined) {
    return failJson(parsed.json, `foxden db: unknown verb "${truncateArg(parsed.unknown)}": status, or upgrade.\n  → foxden db --help   what each does`, { caps });
  }
  const verb: Verb = parsed.verb ?? "status";
  if (verb === "status" && parsed.mode !== "dry-run") {
    return failJson(parsed.json, `foxden db: --${parsed.mode} belongs to \`foxden update --database\`.\n  → foxden update <id> --database --${parsed.mode}`, { caps });
  }
  const refused = refuseOnLaptop({
    // `foxden db`, not `db status`: main refuses the bare call in these words before loading this module.
    command: "foxden db",
    target: product.target,
    injectedRunner: deps.runner !== undefined,
    json: parsed.json,
    platform: deps.platform ?? caps.platform,
    caps,
    env,
  });
  if (refused !== null) return refused;
  const runner = deps.runner ?? product.target.runner;
  const fs = deps.fs ?? product.target.fs;
  const where = product.target.host ?? "this server";
  const writeErr = deps.writeErr ?? defaultStreams().err;
  if (verb === "status") return status(args, parsed, { runner, fs, env, caps, where });
  return upgrade(args, parsed, { runner, fs, env, caps, where, writeErr, deps });
}

interface StatusCtx {
  runner: CommandRunner;
  fs: FsPort;
  env: Env;
  caps: Capabilities;
  where: string;
}

/** The doctor rows judged from one product's facts, through doctor's own functions. */
function dbChecks(db: DbFacts | null, manifest: Manifest): CheckResult[] {
  const facts = { db } as unknown as Facts;
  return [checkDbMajor(facts, manifest), checkBoxPostgres(facts, manifest), checkDbAppSuperuser(facts, manifest), checkDbDrillImage(facts, manifest)].filter(
    (c): c is CheckResult => c !== null,
  );
}

/** `postgres@sha256:266d3c257594`: enough of a digest to tell two apart, short enough for a row. */
export function shortImage(image: string): string {
  return image.replace(/(@sha256:[0-9a-f]{12})[0-9a-f]+$/, "$1");
}

const major = (n: number | null): string => (n === null ? "unknown" : `Postgres ${n}`);

/** The rows `db status` draws for one product: label, what was read, and the doctor row's verdict where there is one. */
export function statusRows(db: DbFacts, checks: readonly CheckResult[]): Array<{ label: string; text: string; status?: CheckResult["status"] }> {
  const verdict = (id: string) => checks.find((c) => c.id === id)?.status;
  const box = db.box ?? null;
  const server = box !== null
    ? !db.container
      ? `${box} is not on this server`
      : !db.running
        ? `${box} is stopped`
        : `${box}: ${db.serverVersion !== null ? `Postgres ${db.serverVersion}, running` : "running; the version was not read"}${db.boxHealth ? ` (${db.boxHealth})` : ""}`
    : !db.container
    ? "no db container yet"
    : !db.running
      ? "stopped"
      : db.serverVersion !== null
        ? `Postgres ${db.serverVersion}, running`
        : "running; the version was not read";
  const data = db.dataMajor === null ? (db.container ? "PG_VERSION not read" : "no data yet") : `Postgres ${db.dataMajor}`;
  const staged =
    db.staged !== null && db.staged.major !== null && db.staged.major !== db.composeMajor
      ? `; this foxden stages Postgres ${db.staged.major}`
      : "";
  const login =
    db.appLogin === null
      ? (db.appNote ?? "not read")
      : db.appSuperuser === null
        ? `${db.appLogin}${db.appNote ? ` (${db.appNote})` : ""}`
        : db.appSuperuser
          ? `${db.appLogin}, a superuser${db.appLogin === db.owner ? " (the database owner)" : ""}: no runtime role yet`
          : `${db.appLogin}, not a superuser`;
  const drill =
    db.drill.state === "follows-compose"
      ? "follows the compose image"
      : db.drill.state === "hard-coded"
        ? `falls back to postgres:${db.drill.major}`
        : db.drill.state === "absent"
          ? "no deploy/restore-verify.sh"
          : "could not tell";
  const rows: Array<{ label: string; text: string; status?: CheckResult["status"] }> = [
    { label: "server", text: server, ...(box !== null ? withStatus(verdict("box-postgres")) : {}) },
    box !== null
      ? { label: "data", text: `${data}; database ${db.boxDatabase ?? "unknown"}${db.owner ? ` as ${db.owner}` : ""}` }
      : { label: "data", text: `${data}${db.volume ? `  volume ${db.volume}` : ""}`, ...withStatus(verdict("db-major")) },
    // On the box's server the compose file's own `db` is behind a profile nobody turns on: it is not the database.
    ...(box !== null ? [] : [{ label: "compose", text: `${major(db.composeMajor)}  ${shortImage(db.composeImage)}  ${db.composeFile}${staged}` }]),
    { label: "app login", text: login, ...withStatus(verdict("db-app-superuser")) },
    { label: "drill", text: drill, ...withStatus(verdict("db-drill-image")) },
  ];
  if (db.upgradeScript) rows.push({ label: "upgrade", text: `${PG_UPGRADE_SCRIPT} is on the server` });
  return rows;
}

function withStatus(status: CheckResult["status"] | undefined): { status?: CheckResult["status"] } {
  return status === undefined ? {} : { status };
}

async function status(args: readonly string[], parsed: Parsed, ctx: StatusCtx): Promise<number> {
  const { caps } = ctx;
  const resolved = await resolveProducts(args, ctx.fs, ctx.env, ctx.runner);
  if (!resolved.ok) return failJson(parsed.json, resolved.error, { caps });
  if (resolved.defaulted) {
    return failJson(parsed.json, "foxden db status: nothing is installed on this server yet.\n  → foxden install   install an app first", {
      caps,
      code: 3,
      extra: { installed: false },
    });
  }
  const products = await Promise.all(
    resolved.manifests.map(async (manifest) => {
      const installed = await ctx.fs.exists(`${manifest.installDir}/.env`);
      const db = installed ? await readDbFacts(ctx.runner, ctx.fs, manifest, manifest.installDir, QUICK_TIMEOUT_MS) : null;
      return { manifest, installed, db, checks: dbChecks(db, manifest) };
    }),
  );
  const failing = products.some((p) => p.checks.some((c) => c.status === "fail"));

  if (parsed.json) {
    emitJson({
      ok: !failing,
      host: ctx.where,
      products: products.map((p) => ({
        id: p.manifest.id,
        name: p.manifest.name,
        installDir: p.manifest.installDir,
        installed: p.installed,
        db: p.db,
        checks: p.checks,
      })),
    });
    return failing ? 1 : 0;
  }

  const out: string[] = [];
  for (const p of products) {
    out.push(`${paint(caps, p.manifest.title, "heading")}  ${paint(caps, p.manifest.installDir, "dim")}`);
    if (!p.installed) {
      out.push(paint(caps, `  not installed on ${ctx.where}`, "dim"));
      continue;
    }
    if (p.db === null) {
      out.push(paint(caps, "  no db service in its compose files: nothing to read", "dim"));
      continue;
    }
    for (const row of statusRows(p.db, p.checks)) {
      const glyph =
        row.status === undefined ? " " : paint(caps, symbol(caps, row.status === "pass" ? "ok" : row.status), row.status === "pass" ? "ok" : row.status === "warn" ? "warn" : "error");
      out.push(`  ${glyph} ${row.label.padEnd(10)}${stripEscapes(row.text)}`);
    }
    for (const c of p.checks) {
      if (c.status !== "pass" && c.fix) out.push(paint(caps, `    → ${stripEscapes(c.fix)}`, "dim"));
    }
  }
  console.log(out.join("\n"));
  return failing ? 1 : 0;
}

interface UpgradeCtx extends StatusCtx {
  writeErr: (s: string) => void;
  deps: DbDeps;
}

const MODE_WORDS: Record<Mode, { doing: string; done: string }> = {
  "dry-run": { doing: "dry run", done: "dry run passed: nothing was changed" },
  apply: { doing: "upgrade", done: "upgraded" },
  rollback: { doing: "rollback", done: "rolled back" },
};

async function upgrade(args: readonly string[], parsed: Parsed, ctx: UpgradeCtx): Promise<number> {
  const { caps, fs, runner, where, writeErr, deps } = ctx;
  const json = parsed.json;
  if (parsed.conflict) {
    return failJson(json, "foxden update --database: --apply and --rollback are opposites; give one.\n  → foxden update <id> --database   the dry run says where the server stands", { caps });
  }
  // Named, never inferred: this stops a product. FOXDEN_PRODUCT counts as naming it, as everywhere.
  if (productFlag(args) === undefined && !ctx.env.FOXDEN_PRODUCT) {
    return failJson(
      json,
      `foxden update --database: name the app whose database moves.\n  → foxden update <${PG_UPGRADE_PRODUCTS.map(displayWord).join("|")}> --database`,
      { caps, extra: { products: PG_UPGRADE_PRODUCTS } },
    );
  }
  const resolved = await resolveProduct(args, fs, ctx.env, undefined, ctx.runner);
  if (!resolved.ok) return failJson(json, resolved.error, { caps });
  const manifest = rootedAt(resolved.manifest, parsed.installDir);
  const installDir = parsed.installDir ?? manifest.installDir;
  const word = displayWord(manifest.id);
  if (!PG_UPGRADE_PRODUCTS.includes(manifest.id)) {
    return failJson(
      json,
      `foxden update --database: ${manifest.title}'s database is not one deploy/pg-major-upgrade.sh moves; it covers ${PG_UPGRADE_PRODUCTS.join(", ")}.\n` +
        `  → foxden db status --product ${word}   which major its data and compose file are on`,
      { caps, extra: { product: manifest.id, covered: false } },
    );
  }
  if (!(await fs.exists(`${installDir}/.env`))) {
    return failJson(json, notInstalledRefusal("db upgrade", manifest, installDir, resolved.defaulted && parsed.installDir === undefined), { caps, code: 3, extra: { installed: false } });
  }
  // The server's major is one window for every product on it, which nothing here builds: this script moves a
  // product's own `db` and would start one beside the data that now lives on the box server.
  const box = await boxServerOf(fs, installDir, manifest);
  if (box !== null) {
    return failJson(
      json,
      `foxden update --database: ${manifest.title}'s database is on the shared Postgres (${box}), not its own db service.\n` +
        `  The server's major is upgraded as one window for every app on it; this script would start an own db beside the data.\n` +
        `  → sudo bash ${BOX_SCRIPT} upgrade   moves the server and everything on it\n` +
        `  → foxden db status --product ${word}   which major the server runs`,
      { caps, extra: { product: manifest.id, box } },
    );
  }

  // The script is the procedure. A box installed before it existed gets this binary's copy, said out loud.
  const script = `${installDir}/${PG_UPGRADE_SCRIPT}`;
  let staged = false;
  if (!(await fs.exists(script))) {
    const text = embeddedUpgradeScript(manifest.id);
    if (text === null) {
      return failJson(json, `foxden update --database: ${script} is not on ${where}, and this foxden carries no copy for ${manifest.title}.\n  → deploy ${manifest.title}: its workflow ships deploy/`, {
        caps,
        code: 3,
        extra: { script, staged: false },
      });
    }
    await fs.mkdir(`${installDir}/deploy`);
    await fs.writeFileAtomic(script, text, 0o700);
    staged = true;
    if (!json) note(`foxden update --database: staged ${script} from this foxden (it was not on ${where})`, undefined, caps);
  }

  if (parsed.mode !== "dry-run" && !parsed.yes && !caps.yes) {
    const question =
      parsed.mode === "apply"
        ? `Move ${manifest.title}'s database on ${where} to the compose file's Postgres major? ${manifest.title} is down for the dump, copy and restore.`
        : `Put ${manifest.title}'s pre-upgrade data back on ${where}? Writes made since the upgrade stay only in the copy it sets aside.`;
    const gate = await confirmGate({
      canAsk: (deps.interactive ?? caps.interactive) && !json,
      ask: deps.ask ?? clackAsk,
      question,
      initialValue: false,
      declined: "foxden update --database: cancelled. Nothing was changed.",
      json,
      caps,
      refusal: `foxden update --database: this would ${parsed.mode === "apply" ? "upgrade" : "roll back"} ${manifest.title}'s database on ${where}`,
      hints: [`  → foxden update ${word} --database   the dry run: preconditions and plan, nothing changed`],
      extra: { product: manifest.id, mode: parsed.mode, host: where },
      role: "error",
    });
    if (gate !== "go") return gate;
  }

  const argv = ["bash", script, "--product", manifest.id, "--dir", installDir];
  if (parsed.mode === "apply") argv.push("--apply", "--yes");
  if (parsed.mode === "rollback") argv.push("--rollback", "--yes");
  const words = MODE_WORDS[parsed.mode];
  if (!caps.quiet) note(`foxden update --database: ${words.doing} of ${manifest.title}'s database on ${where} (${PG_UPGRADE_SCRIPT})`, undefined, caps);

  // The script's lines are the box's bytes: filtered, framed per line, indented under the note.
  const output: string[] = [];
  const gutter = paint(caps, caps.unicode ? "  │" : "  |", "dim");
  const filters = { stdout: escapeFilter(), stderr: escapeFilter() };
  const partial = { stdout: "", stderr: "" };
  const emitLine = (line: string): void => {
    output.push(line);
    if (!caps.quiet) writeErr(`${gutter} ${line}\n`);
  };
  const take = (chunk: string, stream: "stdout" | "stderr"): void => {
    const lines = (partial[stream] + filters[stream](chunk)).split("\n");
    partial[stream] = lines.pop()!;
    for (const line of lines) emitLine(line);
  };
  const clock = deps.now ?? Date.now;
  const started = clock();
  const res = await runner.run(argv, {
    timeoutMs: parsed.mode === "dry-run" ? DRY_RUN_TIMEOUT_MS : APPLY_TIMEOUT_MS,
    onOutput: take,
  });
  for (const stream of ["stdout", "stderr"] as const) {
    const rest = partial[stream] + filters[stream]("", true);
    if (rest !== "") emitLine(rest);
  }
  const seconds = Math.round((clock() - started) / 1000);

  const settleDeps = { allowMotion: motion(caps, args, ctx.env), write: writeErr };
  if (res.code === 0) {
    await playSettle(caps, "ok", `${manifest.title}: ${words.done} (${seconds}s)`, settleDeps);
    if (!json && !caps.quiet) {
      const next =
        parsed.mode === "dry-run"
          ? `foxden update ${word} --database --apply   the upgrade itself`
          : `foxden db status --product ${word}   what the server runs now`;
      writeErr(`${paint(caps, `  → ${next}`, "dim")}\n`);
    }
  } else {
    const what =
      res.code === 2
        ? "refused: nothing was changed (the reason is above)"
        : `stopped (exit ${res.code}): the lines above say what state the server is in and what to run`;
    await playSettle(caps, "fail", `${manifest.title}: ${words.doing} ${what}`, settleDeps);
  }
  if (json) {
    emitJson({ ok: res.code === 0, product: manifest.id, mode: parsed.mode, host: where, installDir, code: res.code, staged, seconds, output });
  }
  return res.code === 0 ? 0 : res.code === 2 ? 2 : 1;
}
