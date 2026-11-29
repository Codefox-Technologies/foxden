/**
 * `foxden checkup`: the Diagnose hub's "everything" row (plan §5): one ladder
 * running `doctor` → `status` → email deliverability (doctor's `email-*` rows,
 * their own rung because the operator acts on them elsewhere) → `backup
 * --verify`, then one verdict: *fit* (0), *running, but*
 * (1), *not ready* (3).
 * Usage: foxden checkup [--product <id>] [--json]
 * Owns no diagnosis: each rung IS the existing command's exported `run`, ports
 * resolved once here, its document coming back through that command's `emit`
 * seam with prose silenced. The last-verdict cache is written as doctor and
 * status write it, because it is they who ran.
 * The restore drill runs PIPED through `LocalRunner`, not on inherited stdio:
 * the ladder redraws in place and nothing may redraw beside unfiltered bytes.
 * Exit is the verdict's: 3 when a rung answered 3 or could not run, 1 for a
 * finding/degraded status/failed drill, else 0. Under `--json` the ladder is
 * silent and the four documents ride inside this command's one.
 */
import { LocalRunner } from "../adapters/local-runner.ts";
import { productOrRefuse } from "../product.ts";
import { RealFs } from "../ports/fs.ts";
import type { FsPort } from "../ports/fs.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { cardFromMessage } from "../term/card.ts";
import { collectJson, emitJson, failJson, note } from "../term/json.ts";
import { ladder } from "../term/ladder.ts";
import { motion as motionAllowed } from "../term/motion.ts";
import { plural } from "../term/format.ts";
import { asciify, paint, symbol } from "../term/render.ts";
import { stripEscapes } from "../term/untrusted.ts";
import { writeLines } from "../term/streams.ts";
import { emitHelp, flagFailure, wantsHelp } from "../term/usage.ts";
import { artifactPrefixOf, gatherCronSchedules, listBackupArtifacts, run as runBackup, type BackupDeps, type SpawnInherit } from "./backup.ts";
import { cronClock } from "./doctor/checks.ts";
import { renderHuman, run as runDoctor, type DoctorDeps } from "./doctor.ts";
import type { CheckResult } from "./doctor/checks.ts";
import { refuseOnLaptop } from "./laptop.ts";
import { askIf, productFlag, resolveProduct, resolveProducts } from "./resolve-product.ts";
import { withRunnerGuard } from "./runner-failure.ts";
import { run as runStatus, type StatusDeps } from "./status.ts";
import type { OperateDeps } from "./deps.ts";
import type { Manifest } from "../manifest/schema.ts";
import type { CommandRunner } from "../ports/runner.ts";

const USAGE = [
  "foxden checkup: usage: foxden checkup [--product <id>] [--json]",
  "  foxden checkup         doctor → status → deliverability → backup verify, then one verdict:",
  "                         fit (exit 0) · running, but (exit 1) · not ready (exit 3)",
  "                         with several products and none named: one verdict line each, then the worst",
  "  foxden checkup --json  one JSON document carrying the four reports and the verdict",
].join("\n");

/** The three commands as `run` functions; injected by tests pinning the verdict. */
export interface CheckupCommands {
  doctor: (args: string[], deps: DoctorDeps) => Promise<number>;
  status: (args: string[], deps: StatusDeps) => Promise<number>;
  backup: (args: string[], deps: BackupDeps) => Promise<number>;
}

export interface CheckupDeps extends OperateDeps {
  fetchImpl?: typeof fetch;
  /** Sink for ladder and report; the launcher hands stdout's writer when it owns
   * the screen, default `writeLines` (ladder on stderr). */
  write?: (s: string) => void;
  sleep?: (ms: number) => Promise<void>;
  /** THIS machine's fs, for the cache; `deps.fs`, else the real disk. */
  localFs?: FsPort;
  /** How the drill is spawned; default a piped `LocalRunner` (see header). */
  spawnInherit?: SpawnInherit;
  commands?: Partial<CheckupCommands>;
  /** Told each product's verdict, for a run over every product (`checkupEvery`). */
  onVerdict?: (verdict: { product: string; name: string; exit: 0 | 1 | 3; line: string }) => void;
}

type Doc = Record<string, unknown>;

function asDoc(value: unknown): Doc | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Doc) : null;
}

/** A refusal's first line minus its `foxden <command>: ` prefix; quotes the box,
 * so it is filtered. */
function reason(doc: Doc | null, fallback: string): string {
  const error = typeof doc?.error === "string" ? doc.error : null;
  if (error === null) return fallback;
  return stripEscapes(error).split("\n")[0]!.replace(/^foxden [a-z-]+: /, "");
}

const VERDICT_WORDS: Record<0 | 1 | 3, string> = { 0: "fit", 1: "running, but", 3: "not ready" };

/** Every installed product's checkup in turn, each one's ladder and grid unshown: a verdict line as each finishes,
 * then the worst of them as the run's own verdict and exit. `--product` gives one product's full report. */
async function checkupEvery(
  args: string[],
  deps: CheckupDeps,
  caps: Capabilities,
  products: ReadonlyArray<{ id: string; name: string }>,
  json: boolean,
): Promise<number> {
  const write = deps.write ?? writeLines;
  const pad = Math.max(...products.map((p) => p.name.length));
  const seen: Array<{ product: string; name: string; exit: 0 | 1 | 3; line: string }> = [];
  const own = args.filter((a) => a !== "--json");
  for (const p of products) {
    let got: { product: string; name: string; exit: 0 | 1 | 3; line: string } | null = null;
    const code = await runCheckup([...own, "--product", p.id], { ...deps, write: () => {}, onVerdict: (v) => void (got = v) }, caps);
    const verdict = got ?? { product: p.id, name: p.name, exit: (code >= 2 ? 3 : code === 1 ? 1 : 0) as 0 | 1 | 3, line: `checkup exited ${code}` };
    seen.push(verdict);
    if (!json) {
      const kind = verdict.exit === 0 ? "ok" : verdict.exit === 1 ? "warn" : "fail";
      const role = verdict.exit === 0 ? "ok" : verdict.exit === 1 ? "warn" : "error";
      write(`${paint(caps, symbol(caps, kind), role)} ${p.name.padEnd(pad)}  ${asciify(caps, verdict.line)}\n`);
    }
  }
  const exit: 0 | 1 | 3 = seen.some((v) => v.exit === 3) ? 3 : seen.some((v) => v.exit === 1) ? 1 : 0;
  const unwell = seen.filter((v) => v.exit !== 0);
  const verdict = VERDICT_WORDS[exit];
  const overall = exit === 0 ? `${verdict}: every product` : `${verdict}${exit === 1 ? " " : ": "}${unwell.map((v) => v.name).join(", ")}`;
  const hints = unwell.length > 0 ? [`foxden checkup --product ${unwell[0]!.product}   ${unwell[0]!.name}'s full report`] : [];
  if (json) {
    emitJson({ ok: exit === 0, verdict, products: seen.map(({ name: _name, ...v }) => ({ ...v, verdict: VERDICT_WORDS[v.exit] })), ...(exit === 0 ? {} : { error: `foxden checkup: ${overall}`, hints }) });
    return exit;
  }
  write("\n");
  write(`${paint(caps, symbol(caps, exit === 0 ? "ok" : exit === 1 ? "warn" : "fail"), exit === 0 ? "ok" : exit === 1 ? "warn" : "error")} ${paint(caps, overall, "heading")}\n`);
  for (const hint of hints) write(`  ${asciify(caps, `→ ${hint}`)}\n`);
  return exit;
}

/** "no backup yet: the first runs tonight at 01:35" when the backup is staged and scheduled and its folder holds no
 * backup; null otherwise, the drill's to judge (a listing that could not be read included). */
export async function noBackupYet(runner: CommandRunner, fs: FsPort, manifest: Manifest): Promise<string | null> {
  const script = `${manifest.installDir}/${manifest.backup.script}`;
  if (!(await fs.exists(script))) return null;
  if ((await gatherCronSchedules(runner, script).catch(() => [])).length === 0) return null;
  const dir = `${manifest.installDir}/backups`;
  const found = (await fs.exists(dir)) ? await listBackupArtifacts(runner, fs, dir, artifactPrefixOf(manifest)) : [];
  if (found === null || found.length > 0) return null;
  return `no backup yet: the first runs tonight at ${cronClock(manifest.backup.cron)}`;
}

export async function run(args: string[], deps: CheckupDeps = {}): Promise<number> {
  const resolvedCaps = deps.caps ?? processCapabilities(args);
  if (wantsHelp(args)) return emitHelp(args, "checkup", asciify(resolvedCaps, USAGE), resolvedCaps);
  const badFlag = flagFailure("foxden checkup", args, resolvedCaps, { positionals: 0 });
  if (badFlag !== null) return badFlag;
  return withRunnerGuard("foxden checkup", args, resolvedCaps, () => runCheckup(args, deps, resolvedCaps));
}

async function runCheckup(args: string[], deps: CheckupDeps, resolvedCaps: Capabilities): Promise<number> {
  const env = deps.env ?? {};
  const caps = deps.platform === undefined ? resolvedCaps : { ...resolvedCaps, platform: deps.platform };
  const product = productOrRefuse(args, caps, env);
  if (!product) return 2;
  const json = args.includes("--json");
  const refused = refuseOnLaptop({
    command: "foxden checkup",
    verb: "examines",
    target: product.target,
    injectedRunner: deps.runner !== undefined,
    json,
    caps,
    env,
  });
  if (refused !== null) return refused;

  const runner = deps.runner ?? product.target.runner;
  const fs = deps.fs ?? product.target.fs;
  const fetchImpl = deps.fetchImpl ?? product.target.fetchImpl;
  const localFs = deps.localFs ?? deps.fs ?? new RealFs();
  const interactive = deps.interactive ?? caps.interactive;
  // Several products and none named: each one's checkup, a verdict line each (launch test: it refused).
  if (productFlag(args) === undefined && !env.FOXDEN_PRODUCT) {
    const every = await resolveProducts(args, fs, env);
    if (every.ok && !every.defaulted && every.manifests.length > 1) return checkupEvery(args, deps, caps, every.manifests.map((m) => ({ id: m.id, name: m.name })), json);
  }
  const resolved = await resolveProduct(args, fs, env, askIf(interactive, deps.ask));
  if (!resolved.ok) {
    if (resolved.cancelled) return 130;
    // The one refusal helper: the sync twin's words (product.ts).
    return failJson(json, resolved.error, { caps: resolvedCaps });
  }
  const manifest = resolved.manifest;
  const commands: CheckupCommands = { doctor: runDoctor, status: runStatus, backup: runBackup, ...deps.commands };
  // Piped (see header). `LocalRunner` never throws on non-zero, so the
  // script's code comes back as the answer.
  const spawnInherit: SpawnInherit = deps.spawnInherit ?? (async (argv) => (await new LocalRunner(env).run(argv)).code);

  // Named once, so the three runs cannot each guess. `--json` is theirs whatever
  // this run is: rungs are drawn from the collected documents.
  const sub = [...args.filter((a) => a !== "--json"), "--product", manifest.id, "--json"];
  const allowMotion = motionAllowed(caps, args, env);
  const write = deps.write ?? writeLines;
  const climb = ladder(
    caps,
    [
      { id: "doctor", label: "doctor" },
      { id: "status", label: "status" },
      { id: "email", label: "email" },
      { id: "backup", label: "backup --verify" },
    ],
    { allowMotion, ...(deps.write ? { write: deps.write } : {}) },
  );

  // Rung 1: doctor, every section, through its own seam.
  climb.start("doctor");
  const doctorReport = collectJson();
  const doctorCode = await commands.doctor(sub, {
    runner,
    fs,
    fetchImpl,
    localFs,
    interactive: false,
    emit: doctorReport.emit,
    quiet: true,
    platform: caps.platform,
    env,
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
  });
  const doctorDoc = asDoc(doctorReport.docs[0]);
  const checks: CheckResult[] = Array.isArray(doctorDoc?.checks) ? (doctorDoc!.checks as CheckResult[]) : [];
  const failing = checks.filter((c) => c.status === "fail");
  // An advisory (nothing is wrong without it) is neither a warning nor a reason for "running, but".
  const warning = checks.filter((c) => c.status === "warn" && c.advisory !== true);
  const advisory = checks.filter((c) => c.status === "warn" && c.advisory === true);
  // A run has `checks`; a failed run carries `error` beside its rows, a refusal none.
  const doctorRan = doctorCode <= 1 && doctorDoc !== null && Array.isArray(doctorDoc.checks);
  if (!doctorRan) {
    climb.fail("doctor", reason(doctorDoc, `doctor exited ${doctorCode}`));
  } else {
    const parts = [];
    if (warning.length > 0) parts.push(`${warning.length} warn`);
    if (failing.length > 0) parts.push(`${failing.length} fail`);
    const said = `doctor: ${parts.length > 0 ? parts.join(", ") : advisory.length > 0 ? `ok, ${advisory.length} good to know` : "ok"}`;
    // A failed check is a failure mark, not a tick beside "1 fail".
    if (failing.length > 0) climb.fail("doctor", said);
    else climb.done("doctor", said);
  }

  // Rung 2: status, prose silenced: the rung is drawn from the document, so a
  // refusal must not also print on stderr.
  let statusCode: number | null = null;
  let statusDoc: Doc | null = null;
  let statusText = "";
  let notAnswering = false;
  if (doctorRan) {
    climb.start("status");
    const statusReport = collectJson();
    const code = await commands.status(sub, {
      runner,
      fs,
      fetchImpl,
      localFs,
      interactive: false,
      emit: statusReport.emit,
      quiet: true,
      platform: caps.platform,
      env,
    });
    statusCode = code;
    statusDoc = asDoc(statusReport.docs[0]);
    const services = Array.isArray(statusDoc?.services) ? (statusDoc!.services as Array<{ state?: unknown; health?: unknown }>) : [];
    const unhealthy = services.filter((s) => s.state !== "running" || s.health === "unhealthy" || s.health === "starting").length;
    const version = asDoc(statusDoc?.version);
    const served = typeof version?.served === "string" ? stripEscapes(version.served) : null;
    if (code === 0) {
      statusText = `${plural(services.length, "service")} healthy${served ? `, serving ${served}` : ""}`;
      climb.done("status", "status: ok");
    } else if (code === 1 && unhealthy === 0 && served === null) {
      // A stopped app container is not in `compose ps`: the silent health address is the product down, a failure.
      notAnswering = true;
      statusText = `${manifest.name} is not answering`;
      climb.fail("status", `status: ${statusText}`);
    } else if (code === 1) {
      statusText =
        unhealthy > 0
          ? `${unhealthy} of ${plural(services.length, "service")} not healthy`
          : `serving ${served}, pinned ${typeof version?.pinned === "string" ? stripEscapes(version.pinned) : "<unknown>"}`;
      climb.done("status", unhealthy > 0 ? `status: ${unhealthy} unhealthy` : "status: behind its pin");
    } else {
      statusText = reason(statusDoc, `status exited ${code}`);
      climb.fail("status", statusText);
    }
  }

  // Rung 3: deliverability: doctor's email rows re-read (no second check), acted on at the DNS host.
  const email = checks.filter((c) => c.id.startsWith("email-"));
  const emailRan = doctorRan && statusCode !== null && statusCode <= 1;
  if (emailRan) {
    climb.start("email");
    if (email.length === 0) {
      climb.skip("email", `${manifest.name} declares no email checks`);
    } else {
      const bad = email.filter((c) => c.status !== "pass");
      const name = (c: CheckResult): string => c.id.replace(/^email-/, "").split("-")[0]!;
      climb.done("email", bad.length === 0 ? "email: ok" : `email: ${bad.map((c) => `${name(c)} ${c.status}`).join(", ")}`);
    }
  }

  // Rung 4: the drill, piped. `backup --verify --json` refuses with 3 for every
  // "not staged" shape, so its words are the rung's.
  let backupCode: number | null = null;
  let backupDoc: Doc | null = null;
  let backupText = "";
  // Day one: nothing to restore yet is not a failed drill (launch test: every fresh product read "the
  // restore drill exited 1" until its first night). Said as information; a drill over a real backup still runs.
  const firstBackup = emailRan ? await noBackupYet(runner, fs, manifest) : null;
  if (firstBackup !== null) {
    climb.skip("backup", firstBackup);
  } else if (emailRan) {
    climb.start("backup");
    const backupReport = collectJson();
    const code = await commands.backup([...sub, "--verify"], {
      runner,
      fs,
      spawnInherit,
      interactive: false,
      emit: backupReport.emit,
      quiet: true,
      platform: caps.platform,
      env,
    });
    backupCode = code;
    backupDoc = asDoc(backupReport.docs[0]);
    if (code === 0) {
      backupText = "the newest artifact restores";
      climb.done("backup", "backup --verify: ok");
    } else if (code === 1) {
      backupText = `the restore drill exited ${code}`;
      climb.fail("backup", `${backupText}; foxden backup --verify shows its output`);
    } else {
      backupText = reason(backupDoc, `backup verify exited ${code}`);
      climb.fail("backup", backupText);
    }
  }

  // 3 for unexaminable or not installed, 1 for a finding, else 0.
  const codes = [doctorCode, statusCode, backupCode].filter((c): c is number => c !== null);
  const exit: 0 | 1 | 3 =
    codes.some((c) => c >= 2) ? 3 : codes.some((c) => c !== 0) || warning.length > 0 ? 1 : 0;
  const verdict = VERDICT_WORDS[exit];
  // "running, but" reads straight on into its reason; the other two take a colon.
  const joint = exit === 1 ? " " : ": ";

  const because: string[] = [];
  // What the human line says: counts only, since the grid above names each finding. The JSON `error` keeps the ids.
  const counted: string[] = [];
  if (exit === 3) {
    because.push(!doctorRan ? reason(doctorDoc, `doctor exited ${doctorCode}`) : statusCode !== null && statusCode >= 2 ? statusText : backupText);
  } else if (exit === 1) {
    if (failing.length > 0) because.push(`${plural(failing.length, "failed check")} (${failing.map((c) => c.id).join(", ")})`);
    if (warning.length > 0) because.push(`${plural(warning.length, "warning")} (${warning.map((c) => c.id).join(", ")})`);
    if (statusCode === 1) because.push(statusText);
    if (backupCode === 1) because.push(backupText);
    const findings = [
      ...(failing.length > 0 ? [plural(failing.length, "failure")] : []),
      ...(warning.length > 0 ? [plural(warning.length, "warning")] : []),
    ];
    if (findings.length > 0) counted.push(findings.join(" and "));
    if (statusCode === 1) counted.push(statusText);
    if (backupCode === 1) counted.push(backupText);
  }
  // Every failure ends in one `→` line naming the next command; `ok:false`
  // with no `error` was an undocumented shape naming nothing to run. `not ready`
  // uses the stopping rung's `hints`; a finding, doctor's grid.
  const stopped = exit === 3 ? (!doctorRan ? doctorDoc : statusCode !== null && statusCode >= 2 ? statusDoc : backupDoc) : null;
  const stoppedHints = typeof stopped?.error === "string" ? (cardFromMessage(stripEscapes(stopped.error)).fix ?? []) : [];
  const nextHints =
    exit === 0
      ? []
      : stoppedHints.length > 0
        ? stoppedHints
        : [...(notAnswering ? ["foxden restart   start it again, then foxden logs if it still does not answer"] : []), "foxden doctor   each finding with its fix"];
  const said = exit === 0 ? null : [`foxden checkup: ${verdict}${joint}${because.join(", ")}`, ...nextHints.map((h) => `  → ${h}`)].join("\n");

  const lineText = (exit === 3 ? because : counted).join(", ");
  deps.onVerdict?.({ product: manifest.id, name: manifest.name, exit, line: lineText === "" ? verdict : `${verdict}${joint}${lineText}` });
  if (json) {
    if (said !== null) note(said, undefined, resolvedCaps);
    emitJson({
      ok: exit === 0,
      verdict,
      ...(said !== null ? { error: said, hints: nextHints } : {}),
      doctor: doctorDoc,
      status: statusDoc,
      backup: backupDoc,
      ...(firstBackup !== null ? { firstBackup } : {}),
    });
    return exit;
  }

  // After the ladder settles: non-pass findings with fixes in doctor's grid, then the line.
  if (doctorRan && failing.length + warning.length > 0) {
    write("\n");
    await renderHuman(checks, caps, { failOnly: true, motion: false, write, ...(deps.sleep ? { sleep: deps.sleep } : {}) });
  }
  const kind = exit === 0 ? "ok" : exit === 1 ? "warn" : "fail";
  const role = exit === 0 ? "ok" : exit === 1 ? "warn" : "error";
  write("\n");
  write(
    `${paint(caps, symbol(caps, kind), role)} ${paint(caps, verdict, "heading")}${lineText === "" ? "" : `${joint}${asciify(caps, lineText)}`}\n`,
  );
  for (const hint of nextHints) write(`  ${asciify(caps, `→ ${hint}`)}\n`);
  return exit;
}
