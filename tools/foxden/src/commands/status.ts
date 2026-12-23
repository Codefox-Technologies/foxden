/**
 * `foxden status`: what is running, which version, healthy or not.
 * Gathers through the injected ports only: `docker compose ps --format json`
 * (a JSON array OR NDJSON by Compose version: both are parsed), `.env`,
 * the manifest's `health.url`, `df -h`, `gatherCronSchedules` (backup.ts) and
 * `ls -t backups/`, and the box updater's `/status` for the auto-update
 * line. Not installed short-circuits and exits 3.
 * `--watch` (plan §4.1) re-gathers every two seconds and redraws in place by
 * moving the cursor up its own line count: never the alternate screen, so what
 * was above it stays. Refused under `--json`: a document is written once.
 */
import { parseComposePs, type ComposeService } from "../adapters/docker.ts";
import { gatherCronSchedules } from "./backup.ts";
import { readEnvValues } from "../env/parse.ts";
import { productOrRefuse } from "../product.ts";
import { composeEnv, handDeployedNote, presentComposeFiles, productCompose } from "../stack/compose.ts";
import { pinnedTag } from "../stack/suite.ts";
import { programHealth, programWords, SUITE_PROGRAMS, suiteProduct, type SuiteProduct } from "../stack/suite-container.ts";
import { refuseOnLaptop } from "./laptop.ts";
import { withRunnerGuard } from "./runner-failure.ts";
import { askIf, notInstalledRefusal, resolveProduct, resolveProducts, rootedAt } from "./resolve-product.ts";
import type { Manifest } from "../manifest/schema.ts";
import { QUICK_TIMEOUT_MS, RunnerError, type CommandRunner } from "../ports/runner.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { probeHealth } from "../adapters/health.ts";
import { writeLines } from "../term/streams.ts";
import { collectJson, emitJson, failJson, note, refuseThrough, type EmitJson } from "../term/json.ts";
import { stripEscapes } from "../term/untrusted.ts";
import { flagFailure } from "../term/usage.ts";
import { statusLine } from "../term/live.ts";
import { asciify, columns, dot, ellipsis, paint, symbol, truncate, whereLine } from "../term/render.ts";
import { fitMeterWidth, meter } from "../term/meter.ts";
import { ERASE_BELOW, ERASE_LINE, cursorUp, motion as motionAllowed } from "../term/motion.ts";
import { settle, settleOrPrint, type SettleRow } from "../term/settle.ts";
import { claimCursor } from "../term/cursor.ts";
import { armKeyWait, type KeyWait } from "../term/pause.ts";
import { ago } from "../term/format.ts";
import { ARCTIC_APP_ID, GAVE_UP_STATES, IN_FLIGHT_STATES, journalOf, journalWords, shortTag, type UpdaterJournal } from "../updater/client.ts";
import { ARCTIC_AUTO_UPDATE_KEY, AUTO_UPDATE_KEY, settingOf } from "./update-auto.ts";
import type { OperateDeps } from "./deps.ts";
import { sleep as defaultSleep } from "../term/sleep.ts";
import { servedSentence, servedStamp, stampJson } from "../stamp.ts";
import { shortSha, type BuildStamp } from "@codefox/shared/updates/build-stamp.ts";

const HEALTH_TIMEOUT_MS = 3000;

/** `--watch`'s redraw interval (plan §4.1). */
const WATCH_INTERVAL_MS = 2000;

export interface StatusDeps extends OperateDeps {
  fetchImpl?: typeof fetch;
  env: Env;
  /** Sink for the human report. */
  write?: (s: string) => void;
  /** Test seam: the settle's hold between its bold and final frames. */
  sleep?: (ms: number) => Promise<void>;
  /** `--watch` seams: the interval, its timer, and the key that ends it. */
  watchIntervalMs?: number;
  setTimeoutImpl?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutImpl?: (t: ReturnType<typeof setTimeout>) => void;
  waitKey?: () => KeyWait;
  /** Where `--json` goes; `checkup` passes a collector (doctor's `DoctorDeps.emit`
   * seam), and a runner failure is then thrown rather than written as a second document. */
  emit?: EmitJson;
  /** No prose on stderr: `checkup` draws its own rung from the document. */
  quiet?: boolean;
  /** Where the progress pulse goes, when it must not share the report's sink (bare `status` holds the report). */
  progressWrite?: (s: string) => void;
  /** Static rows only: no spinner, no redraw (the report is being held and replayed later). */
  noMotion?: boolean;
}

interface ParsedArgs {
  json: boolean;
  installDir?: string;
  watch: boolean;
  verbose: boolean;
}

function parseArgs(args: string[]): ParsedArgs {
  const parsed: ParsedArgs = { json: false, watch: false, verbose: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--json") {
      parsed.json = true;
    } else if (arg === "--watch") {
      parsed.watch = true;
    } else if (arg === "--verbose") {
      parsed.verbose = true;
    } else if (arg === "--install-dir") {
      parsed.installDir = args[++i];
    } else if (arg === "--product") {
      i++; // consumed by resolveProduct
    }
  }
  return parsed;
}

type ServiceHealthKind = "ok" | "warn" | "fail";

function classifyService(svc: ComposeService): ServiceHealthKind {
  if (svc.State !== "running") return "fail";
  if (svc.Health === "unhealthy" || svc.Health === "starting") return "warn";
  return "ok";
}

/** Served version off the health URL (and the stamp beside it): off the wire, so it crosses the escape filter. */
async function fetchServed(fetchImpl: typeof fetch, manifest: Manifest): Promise<{ version: string | null; stamp: BuildStamp | null }> {
  const { version, body } = await probeHealth(fetchImpl, manifest.health.url, HEALTH_TIMEOUT_MS, manifest.health.versionField);
  return { version: version === null ? null : stripEscapes(version), stamp: servedStamp(body) };
}

interface DiskInfo {
  size?: string;
  used?: string;
  avail?: string;
  usePercent?: string;
  line: string;
}

function parseDiskLine(stdout: string): DiskInfo {
  // `df`'s last line prints verbatim when the five-field parse fails: box bytes
  // reach the terminal (audit 17 §F5).
  const lines = stripEscapes(stdout).trim().split("\n");
  const line = lines.at(-1) ?? "";
  const fields = line.trim().split(/\s+/);
  if (fields.length >= 5) {
    return { size: fields[1], used: fields[2], avail: fields[3], usePercent: fields[4], line };
  }
  return { line };
}

interface BackupInfo {
  scheduled: boolean;
  latestArtifact?: string;
}

const DISK_FULL_PERCENT = 90;

/** Disk row: bar, percentage, `df`'s numbers, or the raw `df` line under a
 * five-field parse failure. Reddens at exactly `DISK_FULL_PERCENT`. */
export function diskLine(caps: Capabilities, disk: DiskInfo): string {
  const percent = Number.parseInt(disk.usePercent ?? "", 10);
  if (!Number.isFinite(percent) || !disk.size || !disk.used || !disk.avail) {
    return `disk: ${disk.line}`;
  }
  const role = percent >= DISK_FULL_PERCENT ? ("error" as const) : ("ok" as const);
  const pct = `${percent}%`;
  const tail = `${disk.used} used of ${disk.size}, ${disk.avail} free`;
  // Percentage reserved at 4 cells ("100%") so the tail aligns on every box.
  const width = fitMeterWidth(caps, 6 + 1 + 4 + 2 + tail.length);
  if (width === 0) return `disk  ${paint(caps, pct, role)}  ${tail}`;
  const bar = meter(caps, percent / 100, role, width);
  return `disk  ${bar} ${paint(caps, pct.padStart(4), role)}  ${tail}`;
}

/** The verdict line's one clause, worst first. First four rungs make `exitCode` 1;
 * disk and backup are presentation only, hence the "but …" caveats. */
function verdictCause(
  services: ComposeService[],
  servedVersion: string | null,
  pinnedVersion: string | null,
  versionInSync: boolean,
  disk: DiskInfo,
  backup: BackupInfo,
  /** The product's name, for the one clause that is about the product rather than a service. */
  name: string,
): { kind: ServiceHealthKind; cause: string } {
  const down = services.filter((svc) => classifyService(svc) === "fail");
  if (down[0]) {
    return {
      kind: "fail",
      cause:
        down.length === 1
          ? `${down[0].Service} is ${down[0].State} (1 of ${services.length} services)`
          : `${down[0].Service} and ${down.length - 1} others are not running`,
    };
  }

  const sick = services.filter((svc) => classifyService(svc) === "warn");
  if (sick[0]) {
    return {
      kind: "warn",
      cause:
        sick.length === 1
          ? `${sick[0].Service} is ${sick[0].Health} (1 of ${services.length} services)`
          : `${sick[0].Service} and ${sick.length - 1} others are not healthy`,
    };
  }

  // A stopped app container is not listed by `compose ps`, so this is often the only sign of it.
  if (servedVersion === null) return { kind: "fail", cause: `${name} is not answering` };
  if (!versionInSync) {
    return { kind: "warn", cause: `serving ${servedVersion}, pinned ${pinnedVersion}` };
  }

  const usePercent = Number.parseInt(disk.usePercent ?? "", 10);
  if (Number.isFinite(usePercent) && usePercent >= DISK_FULL_PERCENT) {
    return { kind: "ok", cause: `but disk ${usePercent}% full` };
  }
  if (!backup.scheduled) return { kind: "ok", cause: "but no backup cron" };

  return { kind: "ok", cause: `${services.length} services up, serving ${servedVersion}` };
}

export async function run(args: string[], deps: StatusDeps): Promise<number> {
  const caps = deps.caps ?? processCapabilities(args, deps.env);
  const badFlag = flagFailure("foxden status", args, caps, { boolean: ["--watch", "--all", "--verbose"], valued: ["--install-dir"], positionals: 0 });
  if (badFlag !== null) return badFlag;
  // As `logs` does: an unhonourable flag is refused, not ignored.
  if (args.includes("--watch") && args.includes("--json")) {
    const message =
      "foxden status: --watch is not a thing --json can do; a document is written once, a watch redraws.\n" +
      "  → drop --watch, or poll: `foxden status --json` on your own timer.";
    return failJson(true, message, { caps });
  }
  // A caller carrying the document (`emit`) owns the runner failure too, else two documents.
  if (deps.emit !== undefined) return runStatus(args, deps, caps);
  const named = args.some((a) => a === "--product" || a.startsWith("--product=")) || Boolean(deps.env.FOXDEN_PRODUCT);
  if (named || args.includes("--watch")) {
    return withRunnerGuard("foxden status", args, caps, () => runStatus(args, deps, caps));
  }
  return withRunnerGuard("foxden status", args, caps, () => runBox(args, deps, caps));
}

/** Bare `status` answers for the whole box, the way `doctor` does: "what is running" on a five-product box used to be
 * a refusal asking which one. One product still gets the single report (and a watch stays one product: a redraw is
 * one screen). Every product's report prints in manifest order; the exit code is the worst of them, and `--json` is
 * one document carrying each product's own. */
async function runBox(args: string[], deps: StatusDeps, caps: Capabilities): Promise<number> {
  const product = productOrRefuse(args, caps, deps.env);
  if (!product) return 2;
  // Asked of a named box or an injected one only: with none, `runStatus` refuses and nothing here may run docker.
  const boxRunner = deps.runner ?? (product.target.host === null ? undefined : product.target.runner);
  const resolved = await resolveProducts(args, deps.fs ?? product.target.fs, deps.env, boxRunner).catch(() => null);
  if (resolved === null || !resolved.ok || resolved.manifests.length < 2) return runStatus(args, deps, caps);

  const json = args.includes("--json");
  const products: unknown[] = [];
  const write = deps.write ?? writeLines;
  const everything = args.includes("--all") || args.includes("--verbose");
  const shown: Array<{ name: string; code: number; text: string }> = [];
  let worst = 0;
  for (const manifest of resolved.manifests) {
    const report = json ? collectJson() : null;
    // The human report is held back: a product that is well is one line, and only a sick one is drawn in full.
    let held = "";
    const code = await runStatus(
      [...args, "--product", manifest.id],
      { ...deps, ...(report ? { emit: report.emit, quiet: true } : everything ? {} : { write: (chunk: string) => void (held += chunk), progressWrite: () => {}, noMotion: true }) },
      caps,
    );
    worst = Math.max(worst, code);
    shown.push({ name: manifest.title, code, text: held });
    for (const doc of report?.docs ?? []) products.push({ product: manifest.id, ...(doc as object) });
  }
  if (!json && !everything) {
    // What is wrong comes first; what is well is a line each.
    const sick = shown.filter((p) => p.code !== 0);
    for (const p of sick) write(`${p.text}${p.text.endsWith("\n") ? "" : "\n"}\n`);
    for (const p of shown.filter((p) => p.code === 0)) {
      const verdict = p.text.split("\n")[0] ?? "";
      write(`${p.name}: ${verdict}\n`);
    }
  }
  if (json) emitJson({ ok: worst === 0, products });
  return worst;
}

/** A product (or, when none was named, the whole container) as the suite's supervisor reports it. Exit 1 when a
 * program is down; one still coming up is a warning, as the container's own healthcheck counts it. */
function reportSuite(
  suite: SuiteProduct,
  manifest: Manifest | null,
  box: string,
  out: { json: boolean; caps: Capabilities; emit: EmitJson; write: (s: string) => void; quiet: boolean },
): number {
  const { caps } = out;
  const rows = suite.programs.map((p) => ({ ...p, health: programHealth(p) }));
  const down = rows.filter((r) => r.health === "fail");
  const coming = rows.filter((r) => r.health === "warn");
  const ok = down.length === 0;
  if (out.json) {
    out.emit({
      ok,
      installed: true,
      layout: "suite",
      ...(manifest ? { product: manifest.id } : {}),
      host: box,
      container: suite.container,
      programs: rows.map((r) => ({ name: r.name, phase: r.phase, ready: r.ready, restarts: r.restarts, health: r.health })),
    });
    return ok ? 0 : 1;
  }
  if (out.quiet) return ok ? 0 : 1;
  const verdict = !ok
    ? paint(caps, `${symbol(caps, "fail")} ${down.map((r) => r.name).join(", ")} ${down.length === 1 ? "is" : "are"} down`, "error")
    : coming.length > 0
      ? paint(caps, `${symbol(caps, "warn")} ${coming.map((r) => r.name).join(", ")} still coming up`, "warn")
      : paint(caps, `${symbol(caps, "ok")} healthy`, "ok");
  const width = Math.max(...rows.map((r) => r.name.length), 4);
  const lines = [
    verdict,
    whereLine(caps, { ...(manifest ? { product: manifest.title } : { product: "the suite" }), box, container: suite.container }),
    ...rows.map((r) => {
      const kind = r.health === "fail" ? "fail" : r.health;
      const role = r.health === "fail" ? "error" : r.health;
      return `  ${paint(caps, symbol(caps, kind), role)} ${r.name.padEnd(width)}  ${paint(caps, programWords(r), r.health === "ok" ? "dim" : role)}`;
    }),
  ];
  if (!ok) {
    const first = down[0]!.name;
    lines.push(paint(caps, `  ${caps.unicode ? "→" : "->"} foxden logs${manifest ? ` ${manifest.word}` : ""}   what ${first} said before it stopped`, "dim"));
  }
  out.write(`${lines.join("\n")}\n`);
  return ok ? 0 : 1;
}

async function runStatus(args: string[], deps: StatusDeps, caps: Capabilities): Promise<number> {
  const env = deps.env;
  const product = productOrRefuse(args, caps, env);
  if (!product) return 2;
  const parsed = parseArgs(product.rest);
  const refused = refuseOnLaptop({
    command: "foxden status",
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
  const fetchImpl = deps.fetchImpl ?? product.target.fetchImpl;
  const emit = deps.emit ?? emitJson;
  const refuse = refuseThrough(deps.emit, parsed.json, caps, deps.quiet ?? false);

  const interactive = deps.interactive ?? caps.interactive;
  const resolved = await resolveProduct(args, fs, env, askIf(interactive, deps.ask), runner);
  if (!resolved.ok) {
    if (resolved.cancelled) return 130;
    return refuse(resolved.error);
  }
  const manifest = rootedAt(resolved.manifest, parsed.installDir);
  const installDir = parsed.installDir ?? manifest.installDir;
  const envPath = `${installDir}/.env`;

  const envExists = await fs.exists(envPath);
  const files = await presentComposeFiles(fs, installDir, manifest);
  if (!envExists || !files.installed) {
    // Not installed on its own, but perhaps one of the suite container's programs: the supervisor says how it is.
    if (parsed.installDir === undefined && (resolved.defaulted || SUITE_PROGRAMS[manifest.id] !== undefined)) {
      const suite = await suiteProduct(runner, resolved.defaulted ? null : manifest.id);
      if (suite !== null && suite.programs.length > 0) {
        return reportSuite(suite, resolved.defaulted ? null : manifest, product.target.host ?? "this server", {
          json: parsed.json,
          caps,
          emit,
          write: deps.write ?? writeLines,
          quiet: deps.quiet ?? false,
        });
      }
    }
    // `ok` is the field a caller branches on without knowing the writer.
    return refuse(notInstalledRefusal("status", manifest, installDir, resolved.defaulted && parsed.installDir === undefined), {
      code: 3,
      extra: { installed: false },
    });
  }
  const handDeployed = handDeployedNote(manifest, files);
  if (handDeployed && !parsed.json && !deps.quiet) note(paint(caps, asciify(caps, handDeployed), "dim"), undefined, caps);

  const envMap = readEnvValues(await fs.readFile(envPath));
  // `TAG` is the pin `init` seeds and `update` moves; only a commit-shaped value
  // counts. Absent/blank/`latest` is unpinned: warn, never exit 1.
  const tagValue = await pinnedTag(fs, manifest, installDir, envMap);
  const pinnedVersion = tagValue !== "" && tagValue !== "latest" ? tagValue : null;
  const stackName = envMap.get("STACK_NAME") ?? manifest.stack.name;

  const allowMotion = deps.noMotion !== true && motionAllowed(caps, args, env);
  const write = deps.write ?? writeLines;
  // Alone, the product's own project; inside the suite project, the suite's argv narrowed to this product's services.
  const pc = await productCompose(fs, installDir, manifest, files.present);
  const baseArgv = pc.base;
  // Absolute path: a bare "backup.sh" match reports another product's cron.
  const backupScriptPath = `${installDir}/${manifest.backup.script}`;
  const backupsDir = `${installDir}/backups`;

  /** One reading of the box, port calls in their fixed order; once per redraw. */
  const gather = async (): Promise<Snapshot> => {
    // Five independent readings, one wave. Serially this was ~8 round-trips per
    // snapshot, repeated every WATCH_INTERVAL_MS under --watch: on a link with
    // any latency the redraw could not keep its own interval.
    // `gatherCronSchedules` reads every place a cron can live, not just `crontab -l`:
    // the root crontab alone missed `/etc/cron.d` and advised a second schedule:
    // the fleet's double-backup corruption (audit 13 F3).
    const [psResult, served, diskResult, cronSchedules, backupsDirExists, autoUpdate] = await Promise.all([
      runner.run([...baseArgv, "ps", "--format", "json", ...(pc.services ?? [])], {
        env: pc.services === null ? composeEnv(envMap) : pc.env,
        timeoutMs: QUICK_TIMEOUT_MS,
      }),
      fetchServed(fetchImpl, manifest),
      runner.run(["df", "-h", installDir], { timeoutMs: QUICK_TIMEOUT_MS }),
      gatherCronSchedules(runner, backupScriptPath, { timeoutMs: QUICK_TIMEOUT_MS }),
      fs.exists(backupsDir),
      readAutoUpdate(runner, manifest, envMap),
    ]);

    const servedVersion = served.version;
    const services = parseComposePs(psResult.stdout);
    const versionInSync = pinnedVersion === null || (servedVersion !== null && servedVersion === pinnedVersion);
    const disk = parseDiskLine(diskResult.stdout);
    const backup: BackupInfo = { scheduled: cronSchedules.length > 0 };
    let backupAgeH: number | null = null;

    // `ls` then `stat` stay sequenced: the second needs the first's answer.
    if (backupsDirExists) {
      const lsResult = await runner.run(["ls", "-t", backupsDir], { timeoutMs: QUICK_TIMEOUT_MS });
      const names = stripEscapes(lsResult.stdout)
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      if (names[0]) {
        backup.latestArtifact = names[0];
        backupAgeH = await fs
          .stat(`${backupsDir}/${names[0]}`)
          .then((st) => Math.round((Date.now() - st.mtimeMs) / 3_600_000))
          .catch(() => null);
      }
    }

    const anyServiceBad = services.some((svc) => classifyService(svc) !== "ok");
    const exitCode = anyServiceBad || !versionInSync ? 1 : 0;
    return { services, servedVersion, servedStamp: served.stamp, versionInSync, disk, backup, backupAgeH, exitCode, ...(autoUpdate ? { autoUpdate } : {}) };
  };

  const pulse = statusLine(caps, `asking Docker about ${manifest.title}`, { motion: allowMotion, write: deps.progressWrite ?? deps.write });
  let snap = await gather();
  pulse.stop();

  if (parsed.json) {
    emit({
      installed: true,
      services: snap.services.map((svc) => ({
        name: svc.Service,
        state: svc.State,
        health: svc.Health || null,
        status: svc.Status ?? null,
      })),
      version: { served: snap.servedVersion, pinned: pinnedVersion, inSync: snap.versionInSync, ...stampJson(snap.servedStamp) },
      disk: snap.disk,
      // `ageHours` is what `foxden-admin fleet status` reads ("backed up when"): additive, the two keys above are unchanged.
      backup: { ...snap.backup, ageHours: snap.backupAgeH },
      ...(snap.autoUpdate ? { autoUpdate: snap.autoUpdate } : {}),
    });
    return snap.exitCode;
  }

  const watching = parsed.watch && interactive;
  const intervalMs = deps.watchIntervalMs ?? WATCH_INTERVAL_MS;
  const sleep = deps.sleep ?? defaultSleep;

  /** Draw one report; rows whose state changed since `previous` settle (M5).
   * Returns the lines on screen, for the next `cursorUp()`. */
  const draw = async (rows: ReportRow[], previousStates: Map<string, string> | null, redraw: number): Promise<number> => {
    const fit = (line: string): string => (watching ? truncate(line, caps.columns, ellipsis(caps)) : line);
    // Under --watch each line clears the last draw first (bold frame included), or a
    // shorter reading shows the old tail.
    const erase = watching ? ERASE_LINE : "";
    if (redraw > 0) write(cursorUp(redraw));
    const grid: SettleRow[] = rows.map((row) => {
      if (typeof row === "string") return { line: `${erase}${fit(row)}` };
      const changed = previousStates === null || previousStates.get(row.service) !== row.state;
      const line = `${erase}${fit(`  ${settle(caps, row.kind, row.text)[1]}`)}`;
      return changed ? { kind: row.kind, line } : { line };
    });
    await settleOrPrint(grid, caps, { allowMotion, write, sleep });
    if (redraw > 0) write(ERASE_BELOW);
    return rows.reduce((n, row) => n + (typeof row === "string" ? row.split("\n").length : 1), 0);
  };

  const statesOf = (rows: ReportRow[]): Map<string, string> =>
    new Map(rows.flatMap((r) => (typeof r === "string" ? [] : [[r.service, r.state] as [string, string]])));

  const footer = watching
    ? [paint(caps, asciify(caps, `every ${intervalMs / 1000}s ${dot(caps)} q or Esc to stop`), "dim")]
    : [];

  let rows = renderReport(caps, manifest, installDir, stackName, pinnedVersion, snap, parsed.verbose);
  if (!watching) {
    await draw(rows, null, 0);
    return snap.exitCode;
  }

  // One raw key wait for the whole loop, raced against the interval.
  const setTimeoutImpl =
    deps.setTimeoutImpl ?? ((fn: () => void, ms: number) => setTimeout(fn, ms) as ReturnType<typeof setTimeout>);
  const clearTimeoutImpl = deps.clearTimeoutImpl ?? (clearTimeout as (t: ReturnType<typeof setTimeout>) => void);
  // Silent: the wait's own "\n" lands mid-`draw` and offsets the next `cursorUp(drawn)`.
  const key = (deps.waitKey ?? (() => armKeyWait("", ["q", "esc"], { write: () => undefined })))();
  const showCursor = claimCursor(write);
  let previousStates: Map<string, string> | null = null;
  let drawn = 0;
  let boxGone = false;
  try {
    for (;;) {
      drawn = await draw([...rows, ...footer], previousStates, drawn);
      previousStates = statesOf(rows);
      let timer: ReturnType<typeof setTimeout> | null = null;
      const tick = new Promise<"tick">((resolve) => {
        timer = setTimeoutImpl(() => resolve("tick"), intervalMs);
      });
      const winner = await Promise.race([tick, key.promise.then(() => "key" as const)]);
      if (winner === "key") {
        if (timer !== null) clearTimeoutImpl(timer);
        break;
      }
      try {
        snap = await gather();
      } catch (err) {
        // The box dropping off the network is a state to watch, not the end of the
        // watch: say so in the verdict line's own shape and ask again next tick.
        if (!(err instanceof RunnerError) || err.kind !== "unreachable") throw err;
        boxGone = true;
        rows = [unreachableLine(caps, err.host ?? product.target.host ?? "the server")];
        continue;
      }
      boxGone = false;
      rows = renderReport(caps, manifest, installDir, stackName, pinnedVersion, snap, parsed.verbose);
    }
  } finally {
    // A thrown `gather()` leaves stdin raw with the key wait armed; cancel gives
    // the terminal back (a no-op after a key).
    key.cancel();
    showCursor();
  }
  if ((await key.promise) === null) return 130;
  return boxGone ? 1 : snap.exitCode;
}

/** The whole report while the box does not answer, in the verdict line's shape. */
function unreachableLine(caps: Capabilities, host: string): string {
  return `${paint(caps, symbol(caps, "fail"), "error")} ${paint(caps, "unreachable", "heading")}: ${asciify(
    caps,
    `${host} did not answer, retrying`,
  )}`;
}

export interface Snapshot {
  services: ComposeService[];
  servedVersion: string | null;
  /** What the served build says about itself (release, build number, when), when it reports one. */
  servedStamp: BuildStamp | null;
  versionInSync: boolean;
  disk: DiskInfo;
  backup: BackupInfo;
  backupAgeH: number | null;
  exitCode: number;
  /** Absent for a product with no box updater. */
  autoUpdate?: AutoUpdateInfo;
}

export interface AutoUpdateInfo {
  /** `.env`'s switch, the same enum `update --auto status` reports. */
  setting: "on" | "off";
  /** Arctic: `.env` only SEEDS the switch, the live one is a manager's setting in
   * its own database, which wins once chosen. */
  seedOnly: boolean;
  /** Whether the updater's loop is running (`/status`'s `auto.on`); null when
   * it did not answer, or predates automatic updates. */
  armed: boolean | null;
  reason: string | null;
  checkedAt: string | null;
  /** When `:latest` and the running build agree. */
  current: boolean | null;
  lastState: UpdaterJournal["state"] | null;
  lastTag: string | null;
  finishedAt: string | null;
}

/** One `/status` read, best effort: an updater that does not answer is a line
 * saying so, never a failed `status`. */
async function readAutoUpdate(
  runner: CommandRunner,
  manifest: Manifest,
  envMap: ReadonlyMap<string, string>,
): Promise<AutoUpdateInfo | null> {
  const updater = manifest.updater;
  if (!updater) return null;
  const journal = await journalOf(runner, manifest, envMap).catch(() => null);
  const auto = journal?.auto;
  const seedOnly = updater.appId === ARCTIC_APP_ID;
  return {
    setting: settingOf(envMap, seedOnly ? ARCTIC_AUTO_UPDATE_KEY : AUTO_UPDATE_KEY) === "1" ? "on" : "off",
    seedOnly,
    armed: auto ? auto.on : null,
    reason: auto?.reason ? stripEscapes(auto.reason) : null,
    checkedAt: auto?.checkedAt ?? null,
    current: auto?.latest && auto.running ? auto.latest === auto.running : null,
    lastState: journal?.state ?? null,
    lastTag: journal?.tag ?? null,
    finishedAt: journal?.finishedAt ?? null,
  };
}

/** The one auto-update line under the version row. */
function autoUpdateLine(caps: Capabilities, name: string, info: AutoUpdateInfo): string {
  const last =
    info.lastState && IN_FLIGHT_STATES.has(info.lastState)
      ? `, updating to ${shortTag(info.lastTag)} now`
      : info.lastState && GAVE_UP_STATES.has(info.lastState)
        ? `, last update ${journalWords(info.lastState)}${info.lastTag ? ` (${shortTag(info.lastTag)})` : ""}`
        : "";
  const gaveUp = info.lastState !== null && GAVE_UP_STATES.has(info.lastState);
  if (info.seedOnly) {
    return paint(caps, asciify(caps, `auto: ${info.setting} in .env; ${name}'s own switch wins once a manager sets it${last}`), gaveUp ? "warn" : "dim");
  }
  if (info.setting === "off") {
    return paint(caps, `auto: off${last}; foxden update --auto on`, gaveUp ? "warn" : "dim");
  }
  if (info.armed !== true) {
    const why = info.armed === false ? `the updater has not armed it${info.reason ? ` (${info.reason})` : ""}` : "the updater does not say it is armed";
    return paint(caps, `${symbol(caps, "warn")} auto: on in .env, but ${why}${last}; foxden status --full`, "warn");
  }
  const checked = info.checkedAt && Number.isFinite(Date.parse(info.checkedAt)) ? `, checked ${ago(Math.max(0, Date.now() - Date.parse(info.checkedAt)))}` : "";
  const state = info.current === true ? ", current" : info.reason ? `, ${info.reason}` : "";
  // Only the glyph is coloured on the healthy line; the warn line is painted whole.
  const text = ` auto: on${checked}${state}${last}`;
  return gaveUp
    ? paint(caps, `${symbol(caps, "warn")}${text}`, "warn")
    : `${paint(caps, symbol(caps, "ok"), "ok")}${text}`;
}

/** A report line; `state` is what a redraw compares to decide whether it moved. */
type ReportRow = string | { service: string; state: string; kind: ServiceHealthKind; text: string };

/** The human report as rows: same lines and order, so a pipe's bytes do not change. */
export function renderReport(
  caps: Capabilities,
  manifest: Manifest,
  installDir: string,
  stackName: string,
  pinnedVersion: string | null,
  snap: Snapshot,
  verbose = false,
): ReportRow[] {
  const { services, servedVersion, versionInSync, disk, backup, exitCode } = snap;
  const rows: ReportRow[] = [];

  const verdict = verdictCause(services, servedVersion, pinnedVersion, versionInSync, disk, backup, manifest.title);
  const verdictRole =
    verdict.kind === "ok" ? ("ok" as const) : verdict.kind === "warn" ? ("warn" as const) : ("error" as const);
  rows.push(
    `${paint(caps, symbol(caps, verdict.kind), verdictRole)} ${paint(
      caps,
      exitCode === 0 ? "healthy" : "degraded",
      "heading",
    )}${verdict.cause.startsWith("but ") ? "," : ":"} ${asciify(caps, verdict.cause)}`,
  );
  rows.push("");

  rows.push(
    verbose
      ? `${paint(caps, manifest.title, "heading")}: ${stackName} ${paint(caps, `(${installDir})`, "dim")}`
      : paint(caps, manifest.title, "heading"),
  );
  const kinds = services.map(classifyService);
  const serviceRows = services.map((svc, i) => {
    const kind = kinds[i]!;
    const role = roleOf(kind);
    const healthText = svc.Health ? ` (${svc.Health})` : "";
    return [`  ${paint(caps, symbol(caps, kind), role)}`, svc.Service, paint(caps, svc.State + healthText, role)];
  });
  // Budgeted to the terminal. When `columns` must wrap a cell, lines and services
  // stop pairing up (`services[i]` read past the end and threw), so a wrapped grid
  // draws plain: only one-line-per-service settles.
  const lines = columns(serviceRows, caps.columns);
  // Every service is up: the verdict line says so, and the rows are reference detail behind --verbose.
  if (!verbose && kinds.every((k) => k === "ok")) {
    // nothing to draw
  } else if (lines.length !== services.length) {
    rows.push(...lines);
  } else {
    lines.forEach((line, i) => {
      const svc = services[i]!;
      // `settle` rebuilds from the text after the glyph, so its final frame matches
      // byte for byte.
      const glyph = paint(caps, symbol(caps, kinds[i]!), roleOf(kinds[i]!));
      rows.push({
        service: svc.Service,
        state: `${svc.State}/${svc.Health ?? ""}`,
        kind: kinds[i]!,
        text: line.slice(2 + glyph.length + 1),
      });
    });
  }

  // What a self-hoster quotes: the release the box reports ("0.2.0.139"), else the short SHA, else nothing.
  const servedLabel = snap.servedStamp?.release ?? (servedVersion === null ? null : shortSha(servedVersion));
  const servedWords = servedLabel === null ? "<unknown>" : snap.servedStamp?.release && servedVersion ? `${servedLabel} (${shortSha(servedVersion)})` : servedLabel;
  // The same sentence the product's own banner and Settings > Updates say.
  const named = servedSentence(snap.servedStamp);
  // Unpinned: the box runs whatever :latest is at the next restart. Say so.
  if (servedVersion === null) {
    // Nothing answered: there is no served version to compare with the pin, and an update is not the cure.
    rows.push(paint(caps, `${symbol(caps, "fail")} ${manifest.title} is not answering on its health address`, "error"));
  } else if (pinnedVersion === null) {
    rows.push(
      paint(
        caps,
        `${symbol(caps, "warn")} served ${servedWords}, unpinned (latest); foxden update pins a commit`,
        "warn",
      ),
    );
  } else if (!versionInSync) {
    // The pin is a SHA mechanism, so it is said only when it differs from what is served.
    rows.push(
      `${paint(caps, symbol(caps, "warn"), "warn")} served ${servedWords}, but .env pins ${shortSha(pinnedVersion)}`,
    );
  } else {
    rows.push(`${paint(caps, symbol(caps, "ok"), "ok")} ${named ? asciify(caps, named) : `served ${servedWords}`}`);
  }
  // The console's own two chips, in its words; nothing is said when the loop has not reported.
  if (snap.autoUpdate?.current === true) rows.push("  Up to date");
  else if (snap.autoUpdate?.current === false) rows.push(paint(caps, "  Newer version published: foxden update", "warn"));
  if (snap.autoUpdate) rows.push(autoUpdateLine(caps, manifest.title, snap.autoUpdate));
  // A disk is a figure only when it is nearly full (or unreadable).
  const diskPercent = Number.parseInt(disk.usePercent ?? "", 10);
  if (verbose || !Number.isFinite(diskPercent) || diskPercent >= DISK_FULL_PERCENT) rows.push(diskLine(caps, disk));

  const backupLine = backup.scheduled ? "backup: cron installed" : "backup: cron missing";
  const artifactSuffix = verbose && backup.latestArtifact ? `, latest ${backup.latestArtifact}` : "";
  rows.push(`${backupLine}${artifactSuffix}`);

  const sickest = services.find((svc) => classifyService(svc) !== "ok");
  if (sickest) {
    rows.push(paint(caps, `Next: foxden logs ${sickest.Service}`, "dim"));
  } else if (servedVersion === null) {
    rows.push(paint(caps, "Next: foxden restart, then foxden logs if it still does not answer", "dim"));
  } else if (!versionInSync) {
    rows.push(paint(caps, "Served and pinned versions differ. Next: foxden update", "dim"));
  } else if (!backup.scheduled) {
    rows.push(paint(caps, `All healthy, but no backup cron. Next: foxden backup`, "dim"));
  }
  return rows;
}

function roleOf(kind: ServiceHealthKind): "ok" | "warn" | "error" {
  return kind === "ok" ? "ok" : kind === "warn" ? "warn" : "error";
}
