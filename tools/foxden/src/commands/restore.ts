/**
 * `foxden backup restore`: the eject-manifest runner (R14).
 * R14 is a label, not a PRD pointer (the repo's PRD stops at R10): the decision
 * lives in each
 * manifest's `restore:` block. Flags: see USAGE below.
 * Rebuilds a product on THIS box from an archive `foxden backup` wrote on the
 * old one. Nothing here talks to Codefox; the real work is the fleet's own
 * scripts (deploy/backup.sh + restore-verify.sh, plus a per-product
 * deploy/restore.sh named by the manifest).
 * ORDER (R14): verify archive integrity BEFORE touching the box → preflight
 * report (confirm unless --yes) → restore.sh → regenerate the manifest's re-key
 * list → provider-credential handoff and DNS/TLS note → `foxden doctor` as the
 * success gate, which refuses to declare success on a red row.
 * **Documented CommandRunner exception**: the two product scripts INHERIT stdio
 * so their progress reaches the operator live; argv is still an array, never a
 * shell string (see commands/backup.ts, commands/logs.ts).
 */
import { productOrRefuse } from "../product.ts";
import { waitHealthy } from "../adapters/health.ts";
import { refuseOnLaptop } from "./laptop.ts";
import { RealFs, type FsPort } from "../ports/fs.ts";
import { type CommandRunner } from "../ports/runner.ts";
import { withRunnerGuard } from "./runner-failure.ts";
import { askIf, resolveProduct, rootedAt } from "./resolve-product.ts";
// Type-only: erased at compile time, so the doctor gate stays a dynamic import.
import type { DoctorDeps } from "./doctor.ts";
import type { Manifest } from "../manifest/schema.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { hex32 } from "./init/plan.ts";
import { collectJson, emitJson, failJson, note, type FailOptions } from "../term/json.ts";
import { stripEscapes } from "../term/untrusted.ts";
import { emitHelp, flagFailure } from "../term/usage.ts";
import { progressBar } from "../term/bar.ts";
import { motion } from "../term/motion.ts";
import { playSettle } from "../term/settle.ts";
import { paint, symbol } from "../term/render.ts";
import { clackAsk, confirmGate } from "../term/ask.ts";
/** `SpawnInherit` and its one real implementation are backup.ts's: the two
 * commands spawn the same kind of child (a product script, stdio inherited),
 * and check 6 of scripts/security-check.sh grants that one site, not two. */
import { artifactPrefixOf, realSpawnInherit, type SpawnInherit } from "./backup.ts";
import { busyMessage, envValuesAt, updateInFlight } from "./update-busy.ts";
import type { OperateDeps } from "./deps.ts";

const USAGE = [
  "foxden backup restore: usage: foxden backup restore <archive> [--product <id>] [--yes] [--dry-run] [--json]",
  "                                              [--from-remote <rclone>] [--allow-foreign-archive]",
  "                                              [--non-interactive] [--install-dir <dir>]",
  "  foxden backup restore /var/backups/recall-latest.db.gpg",
  "                                 verify, preflight, restore, re-key, checklist, doctor gate",
  "  foxden backup restore --from-remote r2:arctic/latest.db.gpg",
  "                                 pull the archive off an rclone remote first",
  "  foxden backup restore <archive> --dry-run",
  "                                 print what would happen and touch nothing",
].join("\n");

const RESTORE_VERIFY_SCRIPT = "deploy/restore-verify.sh";

/** The filename a `--from-remote` spec stages under `<installDir>/backups/`, or
 * null. A bare `split("/").pop()` let a spec ending in `..` produce
 * `…/backups/..` (audit 05 §4): one name, one directory, no traversal. */
export function remoteBasename(spec: string): string | null {
  const last = spec.split("/").pop() ?? "";
  if (last === "" || last === "." || last === "..") return null;
  return /^[A-Za-z0-9._-]+$/.test(last) ? last : null;
}

/** True when `archive`'s filename looks like one of THIS product's artifacts.
 * The only check comparing archive with manifest: `restore fennec-….gpg
 * --product recall` went straight to Arctic's restore.sh (audit 05 §4). Prefix
 * from `backup`'s own `artifactPrefixOf`. */
export function archiveMatchesProduct(manifest: Manifest, archive: string): boolean {
  const name = archive.split("/").pop() ?? archive;
  // The stem, not the prefix: the fleet carries `recall.db.gpg` as well as
  // `recall-<stamp>`. Both accepted; `fennec-2026-09-01.gpg` still refused.
  const stem = artifactPrefixOf(manifest).replace(/[-_.]+$/, "");
  if (!name.startsWith(stem)) return false;
  const next = name.charAt(stem.length);
  return next === "" || !/[A-Za-z0-9]/.test(next);
}

/** Up to three minutes for the restored product's health URL to answer healthy; returns either way. */
export async function waitForRestoredHealth(manifest: Manifest, fetchImpl: typeof fetch): Promise<void> {
  await waitHealthy(fetchImpl, manifest.health.url, manifest.health.versionField, {
    consecutive: 1,
    intervalMs: 5_000,
    timeoutMs: 180_000,
    fetchTimeoutMs: 5_000,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: Date.now,
  });
}

export interface RestoreDeps extends OperateDeps {
  /** Handed to the doctor gate, so its DNS/IP lookups run from the box. */
  fetchImpl?: typeof fetch;
  /** Streams a child's stdio to this terminal: the verify + restore scripts. */
  spawnInherit?: SpawnInherit;
  /** Test seam: argv resolution for those scripts (an ssh round trip over `--host`). */
  inheritArgv?: (argv: readonly string[], env?: Record<string, string>) => Promise<string[]>;
  /** The scripts inherit it, so this command cannot run without one. */
  env: Env;
  /** Test seam: the final doctor gate (defaults to `commands/doctor.ts`'s `run`). */
  runDoctor?: (args: string[], deps?: DoctorDeps) => Promise<number>;
  /** Test seam: waits for the restored product to answer before the doctor gate (default: its health URL, up to 3 minutes). */
  waitForHealth?: (manifest: Manifest, fetchImpl: typeof fetch) => Promise<void>;
  write?: (s: string) => void;
}

interface ParsedArgs {
  archive?: string;
  fromRemote?: string;
  installDir?: string;
  allowForeign: boolean;
  dryRun: boolean;
  yes: boolean;
  json: boolean;
  help: boolean;
}

function parseArgs(args: readonly string[]): ParsedArgs {
  const parsed: ParsedArgs = { dryRun: false, yes: false, json: false, help: false, allowForeign: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--help" || arg === "-h") parsed.help = true;
    else if (arg === "--dry-run") parsed.dryRun = true;
    else if (arg === "--yes" || arg === "-y") parsed.yes = true;
    else if (arg === "--json") parsed.json = true;
    else if (arg === "--from-remote") parsed.fromRemote = args[++i];
    else if (arg === "--allow-foreign-archive") parsed.allowForeign = true;
    else if (arg === "--install-dir") parsed.installDir = args[++i];
    else if (arg === "--product") i++; // consumed by resolveProduct
    else if (!arg.startsWith("-") && parsed.archive === undefined) parsed.archive = arg;
  }
  return parsed;
}

/** The preflight report, printed before anything writes and echoed as `plan`
 * under --json. */
interface Preflight {
  archive: string;
  /** The box this lands on. The host is injected invisibly from a saved
   * connection.json, so naming it is the only thing that makes a wrong box
   * visible (audit 05 §1). */
  host: string;
  installDir: string;
  restoreScript: string;
  regenerateSecrets: readonly string[];
  providerHandoff: ReadonlyArray<{ name: string; note: string; key?: string }>;
}

function preflightPlan(manifest: Manifest, archive: string, installDir: string, host: string): Preflight {
  return {
    archive,
    host,
    installDir,
    restoreScript: `${installDir}/${manifest.restore.script}`,
    regenerateSecrets: manifest.restore.regenerateSecrets,
    providerHandoff: manifest.restore.providerHandoff,
  };
}

function printPreflight(caps: Capabilities, manifest: Manifest, plan: Preflight): void {
  const glyph = caps.unicode ? "•" : "-";
  console.log(paint(caps, `foxden backup restore: preflight for ${manifest.name} on ${plan.host}, onto ${plan.installDir}`, "accent"));
  console.log(`  ${glyph} box            ${plan.host}`);
  console.log(`  ${glyph} archive        ${plan.archive}`);
  console.log(`  ${glyph} restore script ${plan.restoreScript}`);
  if (plan.regenerateSecrets.length === 0) {
    console.log(`  ${glyph} re-key         nothing regenerated (secrets carry across as-is)`);
  } else {
    console.log(`  ${glyph} re-key         will regenerate:`);
    for (const key of plan.regenerateSecrets) {
      console.log(paint(caps, `      - ${key}`, "warn"));
    }
  }
  if (plan.providerHandoff.length > 0) {
    console.log(`  ${glyph} operator will still need to (upstream / by hand):`);
    for (const item of plan.providerHandoff) {
      const suffix = item.key ? paint(caps, ` [${item.key}]`, "dim") : "";
      console.log(`      - ${item.name}${suffix}`);
      console.log(paint(caps, `        ${item.note}`, "dim"));
    }
  }
  console.log(
    paint(
      caps,
      "  DNS/TLS: point DNS at this box THEN wait for ACME (a fresh certificate)," +
        " or copy the /opt/<product>/data volume's TLS state across (staleness risk).",
      "dim",
    ),
  );
}

/** Rewrites the given keys in .env with fresh values, preserving every other line
 * and never writing an empty value. */
async function rewriteKeys(
  fs: FsPort,
  installDir: string,
  keys: readonly string[],
  values: Record<string, string>,
): Promise<void> {
  if (keys.length === 0) return;
  const envPath = `${installDir}/.env`;
  const raw = await fs.readFile(envPath);
  const rewritten = raw
    .split("\n")
    .map((line) => {
      const match = /^([A-Z_][A-Z0-9_]*)=/.exec(line);
      if (!match) return line;
      const key = match[1]!;
      if (!keys.includes(key)) return line;
      const fresh = values[key];
      if (fresh === undefined) return line;
      return `${key}=${fresh}`;
    })
    .join("\n");
  await fs.writeFileAtomic(envPath, rewritten, 0o600);
}

export async function run(args: string[], deps: RestoreDeps): Promise<number> {
  return withRunnerGuard("foxden backup restore", args, deps.caps ?? processCapabilities(args, deps.env), () => runRestore(args, deps));
}

async function runRestore(args: string[], deps: RestoreDeps): Promise<number> {
  const runEnv = deps.env;
  const spawnInherit = deps.spawnInherit ?? realSpawnInherit(runEnv);
  const caps = deps.caps ?? processCapabilities(args, runEnv);
  const product = productOrRefuse(args, caps, runEnv);
  if (!product) return 2;
  const parsed = parseArgs(product.rest);
  // term/motion.ts is the one predicate: `caps` cannot see `--no-anim`.
  const allowMotion = motion(caps, args, runEnv);
  const termDeps = deps.write ? { write: deps.write } : {};
  /** One of the two inherited-stdio scripts, framed: an M3 bar over the argv
   * resolution, erased BEFORE the child gets the terminal: nothing of ours may
   * redraw beside bytes we do not filter: then an M5 settle. */
  const framed = async (script: string, argv: string[], scriptEnv: Record<string, string>, said: string): Promise<number> => {
    const name = script.split("/").pop() ?? script;
    const framing = allowMotion ? progressBar(caps, `foxden backup restore: preparing ${name}`, { allowMotion }, termDeps) : null;
    // `scriptEnv` twice on purpose: over `--host` it travels inline in the
    // remote command; locally the child IS the script and inherits it.
    const resolved = await (deps.inheritArgv ?? product.target.inheritArgv)(argv, scriptEnv);
    framing?.stop();
    note(said, undefined, caps);
    // The whole run environment with the script's own laid over: composed HERE,
    // not left to the factory: `deps.spawnInherit` is a seam, and what the child
    // is handed must not depend on which side of it the caller is looking from.
    const childEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(runEnv)) if (v !== undefined) childEnv[k] = v;
    const code = await spawnInherit(resolved, { stdoutToStderr: parsed.json, env: { ...childEnv, ...scriptEnv } });
    if (allowMotion) {
      await playSettle(caps, code === 0 ? "ok" : "fail", `${name} ${code === 0 ? "finished" : `exited ${code}`}`, {
        ...termDeps,
        allowMotion,
      });
    }
    return code;
  };
  if (parsed.help) {
    return emitHelp(args, "restore", USAGE, caps);
  }
  // The flag check precedes the laptop refusal: `restore x.gpg --nosuchflag` on
  // a Mac answered "go get a Linux server" (audit 12 §B1, 13 §F10 edge 3).
  // `--identity` is NOT listed: `splitTarget` consumes it as a global (audit 05 §12).
  const badFlag = flagFailure("foxden backup restore", args, caps, {
    boolean: ["--dry-run", "--yes", "-y", "--allow-foreign-archive"],
    valued: ["--from-remote", "--install-dir"],
    // One word: the archive; a second used to be dropped on the floor.
    positionals: 1,
  });
  if (badFlag !== null) return badFlag;
  const refused = refuseOnLaptop({
    command: "foxden backup restore",
    verb: "restores onto",
    target: product.target,
    injectedRunner: deps.runner !== undefined,
    json: parsed.json,
    platform: deps.platform ?? caps.platform,
    caps,
    env: runEnv,
  });
  if (refused !== null) return refused;
  const runner = deps.runner ?? product.target.runner;
  const fs = deps.fs ?? product.target.fs;
  const interactive = deps.interactive ?? caps.interactive;

  if (!parsed.archive && !parsed.fromRemote) {
    return failJson(parsed.json, "foxden backup restore: no archive given.\n  → pass the archive path, or `--from-remote <rclone>` to pull one first.", { caps });
  }

  // Every phase reached, so `--json` ends in ONE document instead of the two or
  // three it streamed: `JSON.parse(stdout)` threw on the second (audit 03 §5).
  const phases: Array<Record<string, unknown>> = [];
  const finish = (ok: boolean, extra?: Record<string, unknown>): void => {
    if (parsed.json) emitJson({ ok, ...extra, phases });
  };
  // Every refusal past here in one shape, carrying the phases reached: three
  // were a raw `emitJson` beside a painted `note`, and lost their `hints`.
  const abort = (message: string, opts: Omit<FailOptions, "caps"> = {}): number =>
    failJson(parsed.json, message, {
      role: "error",
      code: 1,
      ...opts,
      extra: { ...opts.extra, phases },
      caps,
    });

  const resolved = await resolveProduct(args, fs, runEnv, askIf(interactive, deps.ask));
  if (!resolved.ok) {
    if (resolved.cancelled) return 130;
    return failJson(parsed.json, resolved.error, { caps });
  }
  const manifest = rootedAt(resolved.manifest, parsed.installDir);
  const installDir = parsed.installDir ?? manifest.installDir;
  const verifyScript = `${installDir}/${RESTORE_VERIFY_SCRIPT}`;
  const restoreScript = `${installDir}/${manifest.restore.script}`;

  // Refusal 1: nothing to run. The exact fix, same shape as backup.
  if (!(await fs.exists(restoreScript))) {
    const message =
      `foxden backup restore: ${restoreScript} is not installed.\n` +
      "  → run `foxden init` on this box to stage the product's deploy scripts (backup.sh, restore.sh, restore-verify.sh), then rerun this with the archive.";
    return failJson(parsed.json, message, { extra: { installed: false, script: restoreScript }, code: 3, caps });
  }

  // Refusal 2: without the passphrase the archive cannot be opened, said
  // explicitly, not as a bare "restore failed".
  const env = Object.fromEntries(await envValuesAt(fs, installDir));
  const passphraseFile = env.BACKUP_PASSPHRASE_FILE ?? "";
  if (passphraseFile === "" || !(await fs.exists(passphraseFile))) {
    const message =
      `foxden backup restore: BACKUP_PASSPHRASE_FILE ${passphraseFile ? `(${passphraseFile}) does not exist` : "is not set in .env"}.\n` +
      "  → put the passphrase file the archive was encrypted with in place first; a new passphrase will NOT open the old archive.";
    return failJson(parsed.json, message, { extra: { reason: "BACKUP_PASSPHRASE_FILE missing", passphraseFile: passphraseFile || null }, code: 3, caps });
  }

  // Step 1: pull from the rclone remote through the runner (argv, never a shell
  // string), staged under installDir/backups where backup.sh writes.
  let archivePath = parsed.archive ?? "";
  if (parsed.fromRemote) {
    const localDir = `${installDir}/backups`;
    const basename = remoteBasename(parsed.fromRemote);
    if (basename === null) {
      return failJson(
        parsed.json,
        `foxden backup restore: --from-remote "${parsed.fromRemote}" does not end in a filename foxden will write.\n` +
          "  → name the archive itself, e.g. `--from-remote r2:arctic/recall-2026-09-01.db.gpg` (letters, digits, dot, dash and underscore only).", { caps },
      );
    }
    archivePath = `${localDir}/${basename}`;
    if (parsed.dryRun) {
      note(`foxden backup restore: --dry-run: would rclone copy ${parsed.fromRemote} -> ${archivePath}`, undefined, caps);
    } else {
      const res = await runner.run(["rclone", "copyto", parsed.fromRemote, archivePath]);
      if (res.code !== 0) {
        // rclone's stderr quotes the remote and is printed verbatim, so it is
        // escaped (audit 17 §F5); the document's `stderr` stays byte-exact.
        return abort(`foxden backup restore: rclone copyto ${parsed.fromRemote} exited ${res.code}: ${stripEscapes(res.stderr).trim()}`, {
          extra: { reason: "rclone failed", stderr: res.stderr },
          code: 1,
        });
      }
    }
  }

  // Step 1b: the one check that catches a restore aimed at the wrong manifest.
  // The escape hatch is explicit: operators do rename archives under pressure.
  if (!parsed.allowForeign && !archiveMatchesProduct(manifest, archivePath)) {
    const prefix = artifactPrefixOf(manifest);
    return failJson(
      parsed.json,
      `foxden backup restore: ${archivePath.split("/").pop() ?? archivePath} does not look like an archive from ${manifest.name}; ${manifest.name}'s are named ${prefix}….\n` +
        `  → check the archive, or re-run with --product <the product it came from>\n` +
        "  → --allow-foreign-archive   restore it anyway, if you renamed it yourself",
      { extra: { reason: "archive does not match product", expectedPrefix: prefix, archive: archivePath }, code: 2, caps },
    );
  }

  // Step 2: verify BEFORE touching anything, `restore-verify.sh` proves the
  // archive round-trips. A missing script names the fix, never skips.
  if (!(await fs.exists(verifyScript))) {
    const message =
      `foxden backup restore: ${verifyScript} is not installed; cannot verify archive integrity before restoring.\n` +
      "  → run `foxden init --resume` to stage restore-verify.sh alongside backup.sh.";
    return failJson(parsed.json, message, { extra: { installed: false, script: verifyScript }, code: 3, caps });
  }

  // Step 3: preflight report. Confirm before writing when we can.
  const where = product.target.host ?? "this box";
  const plan = preflightPlan(manifest, archivePath, installDir, where);
  phases.push({ phase: "preflight", plan, dryRun: parsed.dryRun });
  if (!parsed.json) printPreflight(caps, manifest, plan);

  if (parsed.dryRun) {
    if (!parsed.json) console.log(paint(caps, "foxden backup restore: --dry-run: nothing was written.", "dim"));
    finish(true);
    return 0;
  }

  // The updater snapshots and may put its own database back; two restores
  // racing each other leave whichever finished last.
  const busy = await updateInFlight(runner, fs, manifest, installDir);
  if (busy) {
    return abort(busyMessage("foxden backup restore", manifest, busy, "overwrite the database it is migrating"), {
      extra: { reason: "update in progress", journal: busy },
    });
  }

  // `--yes` is a GLOBAL boolean (term/usage.ts); reading only the local one gave
  // the suite two conventions for one flag (audit 05 §12).
  // No terminal is not consent to overwrite a production database (audit 03 §8).
  if (!parsed.yes && !caps.yes) {
    const gate = await confirmGate({
      canAsk: interactive && !parsed.json,
      ask: deps.ask ?? clackAsk,
      question: `Restore ${manifest.name} on ${where} from ${archivePath} onto ${installDir}?`,
      declined: "foxden backup restore: cancelled.",
      json: parsed.json,
      caps,
      refusal: `foxden backup restore: this would overwrite ${manifest.name} on ${where} at ${installDir}`,
      fail: abort,
    });
    if (gate !== "go") return gate;
  }

  // Step 4: verify the archive, streaming the script's output; the exit code
  // decides. `COMPOSE_DIR` must reach the scripts or `--install-dir` is ignored
  // and the restore lands in `/opt/<product>` regardless.
  const scriptEnv = { COMPOSE_DIR: installDir };
  const verifyCode = await framed(
    verifyScript,
    [verifyScript, archivePath],
    scriptEnv,
    `foxden backup restore: verifying archive integrity via ${verifyScript}`,
  );
  phases.push({ phase: "verify", code: verifyCode });
  if (verifyCode !== 0) {
    const message = `foxden backup restore: archive verification FAILED (${verifyScript} exited ${verifyCode}); refusing to touch the box.`;
    return abort(message, { extra: { phase: "verify", code: verifyCode } });
  }

  // Step 5: run the restore, stdio streamed, silence reads as a hang.
  const restoreCode = await framed(restoreScript, [restoreScript, archivePath], scriptEnv, `foxden backup restore: running ${restoreScript}`);
  phases.push({ phase: "restore", code: restoreCode });
  if (restoreCode !== 0) {
    const message = `foxden backup restore: ${restoreScript} exited ${restoreCode}; the restore did not complete.`;
    return abort(message, { extra: { phase: "restore", code: restoreCode } });
  }

  // Step 6: re-key every regenerate-on-eject key, written back to .env
  // atomically, warned per key: sessions/tokens tied to the OLD host are gone.
  // restore.sh has already started the stack on the old .env by now, so a key a running container reads (the
  // updater's secret, a runtime login's password) must never be listed: nothing here restarts what reads it, and
  // every manifest's list is empty for that reason (manifest.test.ts holds them to it).
  const regenerated: Record<string, string> = {};
  for (const key of manifest.restore.regenerateSecrets) {
    regenerated[key] = hex32();
    if (!parsed.json) {
      console.log(paint(caps, `  ${symbol(caps, "warn")} regenerated ${key}; anything wrapped with the old value is now unusable`, "warn"));
    }
  }
  await rewriteKeys(fs, installDir, manifest.restore.regenerateSecrets, regenerated);

  // Step 7: the operator's checklist, credentials only they can transfer, plus
  // the DNS/TLS note. In the --json document too, so a scripted eject keeps it.
  if (parsed.json) {
    phases.push({
      phase: "handoff",
      regenerated: Object.keys(regenerated),
      providerHandoff: manifest.restore.providerHandoff,
    });
  } else {
    if (manifest.restore.providerHandoff.length > 0) {
      console.log("");
      console.log(paint(caps, "foxden backup restore: operator handoff; do these upstream (foxden cannot):", "accent"));
      for (const item of manifest.restore.providerHandoff) {
        const suffix = item.key ? paint(caps, ` [${item.key}]`, "dim") : "";
        console.log(`  ${symbol(caps, "warn")} ${item.name}${suffix}`);
        console.log(paint(caps, `      ${item.note}`, "dim"));
      }
    }
  }

  // Step 7b: let the product come up before it is judged. Cape's engine settles for about a minute after a start
  // (soft-launch test: a good restore of Cape read "doctor gate FAILED" because doctor asked at once).
  // Never decides anything: doctor is still the gate, and a product that never answers fails it as before.
  await (deps.waitForHealth ?? waitForRestoredHealth)(manifest, deps.fetchImpl ?? product.target.fetchImpl);

  // Step 8: doctor is the success gate, no success while red rows remain.
  const doctorArgs = ["--product", manifest.id, ...(parsed.json ? ["--json"] : []), ...(parsed.installDir ? ["--install-dir", parsed.installDir] : [])];
  const runDoctor = deps.runDoctor ?? (async (a: string[], d?: DoctorDeps) => (await import("./doctor.ts")).run(a, d));
  // Doctor's document is collected through its `emit` seam and carried inside
  // this command's single one.
  const doctorReport = collectJson();
  // The gate must examine the SAME box the restore landed on: `doctorArgs`
  // carries no `--host` (splitTarget consumed it), so doctor certified the
  // laptop green while the remote box went unlooked-at (SB1.2). The target's
  // trio goes across; the last-verdict cache stays on THIS machine
  // (`SshFs.mkdir` drops its mode).
  const doctorCode = await runDoctor(doctorArgs, {
    emit: doctorReport.emit,
    runner,
    fs,
    fetchImpl: deps.fetchImpl ?? product.target.fetchImpl,
    localFs: deps.fs ?? new RealFs(),
  });
  phases.push({ phase: "doctor", code: doctorCode, ...(doctorReport.docs.length > 0 ? { report: doctorReport.docs[0] } : {}) });
  if (doctorCode !== 0) {
    const message = `foxden backup restore: doctor gate FAILED (exit ${doctorCode}); restore completed but the box is not healthy. Read the rows above and fix, then rerun \`foxden doctor\`.`;
    return abort(message, { extra: { phase: "doctor", code: doctorCode } });
  }

  finish(true);
  if (!parsed.json) {
    console.log("");
    console.log(paint(caps, `${symbol(caps, "ok")} restore complete: ${manifest.name} runs on this box, doctor is green.`, "ok"));
    console.log(paint(caps, "  next: point DNS here (then wait for ACME), and work through the handoff list above.", "dim"));
  }
  return 0;
}
