/**
 * `foxden restart [service…]`: bring the stack (or named services) back up on
 * the current `.env`, then wait for the health gate.
 * `up -d --force-recreate`, NOT `compose restart`: the latter keeps the old
 * container and its old environment, so a `foxden config set` would look applied
 * and change nothing.
 * Recreating takes the product down, so it confirms as `restore` does: the box is
 * named at every ask, `--dry-run` writes nothing, and no terminal is not consent:
 * a pipe without `--yes` is refused (audit 05 §2). The picker IS the confirmation
 * when it runs. Every service name is validated against `ps --services` before it
 * reaches argv, as `logs` does.
 * Recreating two services was two runs: two `ps`, two health gates, two windows
 * of downtime: for a question compose already answers in one (`up -d a b`). So
 * the question is plural wherever the operator is: the picker's last row opens a
 * multi-select, and the flag and positional both take a list.
 * The updater sidecar is left out of the forced recreate of "the whole stack"
 * (named, it is recreated), and nothing is recreated while it is mid-update: it
 * owns that update's rollback. It reads `.env` only when it starts, so after the
 * stack it gets a plain `up -d`: compose recreates it only when its settings
 * changed, and says nothing to it while an update runs.
 */
import { QUICK_TIMEOUT_MS } from "../ports/runner.ts";
import { productOrRefuse } from "../product.ts";
import { composeBaseArgv, readComposeEnv, handDeployedNote, presentComposeFiles } from "../stack/compose.ts";
import { refuseOnLaptop } from "./laptop.ts";
import { askIf, notInstalledRefusal, resolveProduct, rootedAt } from "./resolve-product.ts";
import { withRunnerGuard } from "./runner-failure.ts";
import { processCapabilities, type Env } from "../term/capabilities.ts";
import { waitHealthy } from "../adapters/health.ts";
import { emitJson, failJson, note } from "../term/json.ts";
import { emitHelp, flagFailure } from "../term/usage.ts";
import { ladder } from "../term/ladder.ts";
import { motion } from "../term/motion.ts";
import { paint, symbol } from "../term/render.ts";
import { cancelled, clackAsk, confirmGate } from "../term/ask.ts";
import { busyMessage, updateInFlight } from "./update-busy.ts";
import type { OperateDeps } from "./deps.ts";
import { sleep as defaultSleep } from "../term/sleep.ts";

const USAGE = [
  "foxden restart: usage: foxden restart [<service>…] [--yes] [--dry-run] [--no-wait] [--json]",
  "                                      [--install-dir <dir>] [--product <id>]",
  "  foxden restart                     on a terminal: the whole stack, one service, or several",
  "  foxden restart caddy               one service, then wait for the health gate",
  "  foxden restart web worker          several, recreated in one compose call",
  "  foxden restart --service web,worker  the same thing, spelled as a flag",
  "  foxden restart --dry-run           print what would be recreated and touch nothing",
  "  foxden restart --yes               confirm without a terminal (a pipe is refused without it)",
].join("\n");
/** The select's "everything" row: never a real compose service name. */
export const WHOLE_STACK = "\0stack";
/** The select's "several…" row: the one answer that opens a second prompt, and
 * only offered when there are ≥ 2 services to combine. Keeping it a row rather
 * than making the whole picker a multi-select is what leaves the two common
 * answers: the stack, one service, at a single keypress. */
export const SEVERAL = "\0several";
const HEALTH_TIMEOUT_MS = 90_000;
const HEALTH_POLL_MS = 3_000;
const HEALTH_FETCH_TIMEOUT_MS = 3_000;
/** Answers in a row that end the gate. One called a container that answered once
 * and died healthy (audit 13 F8, 16 HIGH 6); three costs 3s on every restart. */
const HEALTH_CONSECUTIVE_OK = 2;

export interface RestartDeps extends OperateDeps {
  fetchImpl?: typeof fetch;
  /** Injected so the health poll costs a test nothing. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  env: Env;
  write?: (s: string) => void;
}

interface ParsedArgs {
  /** Non-empty when given; never `[]`, so "named nothing" stays `undefined`. */
  services?: string[];
  wait: boolean;
  json: boolean;
  yes: boolean;
  dryRun: boolean;
  installDir?: string;
  help: boolean;
  /** Both spellings given, naming different sets: refused rather than one
   * silently winning. Rendered, not raw: the message prints them. */
  serviceConflict?: { positional: string; flag: string };
}

/** The positionals ARE the services (`foxden restart web worker`); `--service
 * web,worker`: repeatable, comma-separated, is an accepted alias for them,
 * because the help once showed only the positional and `--service` read like a
 * flag that had simply been forgotten. One list ends up in `parsed.services` and
 * every name in it is validated against `ps --services` either way. */
function parseArgs(args: readonly string[]): ParsedArgs {
  const parsed: ParsedArgs = { wait: true, json: false, yes: false, dryRun: false, help: false };
  let rest = false;
  const positional: string[] = [];
  const flag: string[] = [];
  // A repeat adds, it does not replace, and a name given twice is one service:
  // `restart web web` must not hand docker the same container twice.
  const add = (into: string[], value: string | undefined): void => {
    for (const name of (value ?? "").split(",").map((part) => part.trim()).filter(Boolean)) {
      if (!into.includes(name)) into.push(name);
    }
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--help" || arg === "-h") parsed.help = true;
    else if (arg === "--no-wait") parsed.wait = false;
    else if (arg === "--json") parsed.json = true;
    else if (arg === "--yes" || arg === "-y") parsed.yes = true;
    else if (arg === "--dry-run") parsed.dryRun = true;
    else if (arg === "--install-dir") parsed.installDir = args[++i];
    else if (arg === "--service") add(flag, args[++i]);
    else if (arg.startsWith("--service=")) add(flag, arg.slice("--service=".length));
    else if (arg === "--") rest = true;
    else if (rest || !arg.startsWith("-")) add(positional, arg);
  }
  // Same names in either spelling is agreement, whatever the order.
  const same = positional.length === flag.length && positional.every((name) => flag.includes(name));
  if (positional.length > 0 && flag.length > 0 && !same) {
    parsed.serviceConflict = { positional: positional.join(" "), flag: flag.join(",") };
  }
  const services = positional.length > 0 ? positional : flag;
  if (services.length > 0) parsed.services = services;
  return parsed;
}

export async function run(args: string[], deps: RestartDeps): Promise<number> {
  return withRunnerGuard("foxden restart", args, deps.caps ?? processCapabilities(args, deps.env), () => runRestart(args, deps));
}

async function runRestart(args: string[], deps: RestartDeps): Promise<number> {
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? Date.now;
  const runEnv = deps.env;
  const caps = deps.caps ?? processCapabilities(args, runEnv);

  const product = productOrRefuse(args, caps, runEnv);
  if (!product) return 2;
  const runner = deps.runner ?? product.target.runner;
  const fs = deps.fs ?? product.target.fs;
  const fetchImpl = deps.fetchImpl ?? product.target.fetchImpl;
  const parsed = parseArgs(product.rest);
  const interactive = deps.interactive ?? caps.interactive;
  const ask = deps.ask ?? clackAsk;
  // `motion()` (term/motion.ts): `caps` alone cannot see `--no-anim`.
  const termDeps = {
    allowMotion: motion(caps, args, runEnv),
    ...(deps.write ? { write: deps.write } : {}),
    ...(deps.now ? { now: deps.now } : {}),
  };
  if (parsed.help) {
    return emitHelp(args, "restart", USAGE, caps);
  }
  // `--yes`/`-y` are GLOBAL (term/usage.ts), listed only for completeness.
  const badFlag = flagFailure("foxden restart", args, caps, {
    boolean: ["--no-wait", "--dry-run", "--yes", "-y"],
    valued: ["--install-dir", "--service"],
    // One per service now; the names themselves are checked against `ps`.
    positionals: (words) => words.length,
  });
  if (badFlag !== null) return badFlag;
  // Two names for one thing, naming two different things: guessing which the
  // operator meant would recreate the wrong container.
  if (parsed.serviceConflict) {
    const { positional, flag } = parsed.serviceConflict;
    return failJson(
      parsed.json,
      `foxden restart: given two different sets of services: "${positional}" and --service "${flag}".\n` +
        `  → foxden restart ${positional}   or   foxden restart --service ${flag}`,
      { extra: { reason: "conflicting service", positional, flag }, caps },
    );
  }
  const refused = refuseOnLaptop({
    command: "foxden restart",
    verb: "restarts the stack on",
    target: product.target,
    injectedRunner: deps.runner !== undefined,
    json: parsed.json,
    platform: deps.platform ?? caps.platform,
    caps,
    env: runEnv,
  });
  if (refused !== null) return refused;

  // Flag, else the one installed, else ask: a compiled-in default restarted
  // Arctic on a box that never installed it.
  const resolved = await resolveProduct(args, fs, runEnv, askIf(interactive, deps.ask));
  if (!resolved.ok) {
    if (resolved.cancelled) return 130;
    return failJson(parsed.json, resolved.error, { caps });
  }
  const manifest = rootedAt(resolved.manifest, parsed.installDir);

  const installDir = parsed.installDir ?? manifest.installDir;
  // The one refusal helper: a bare note carried no `error`, `hints` or `→`.
  if (!(await fs.exists(`${installDir}/.env`))) {
    return failJson(parsed.json, notInstalledRefusal("restart", manifest, installDir), {
      code: 3,
      extra: { installed: false },
      caps,
    });
  }

  const env = await readComposeEnv(fs, installDir);
  const files = await presentComposeFiles(fs, installDir, manifest);
  const handDeployed = handDeployedNote(manifest, files);
  if (handDeployed && !parsed.json) note(paint(caps, handDeployed, "dim"), undefined, caps);
  const baseArgv = composeBaseArgv(installDir, files.present.length > 0 ? files.present : manifest.stack.composeFiles);

  // A saved connection aims this command invisibly; naming the box at every ask is
  // what makes a wrong one visible (audit 05 §2).
  const where = product.target.host ?? "this box";

  if (!parsed.dryRun) {
    const busy = await updateInFlight(runner, fs, manifest, installDir);
    if (busy) {
      return failJson(parsed.json, busyMessage("foxden restart", manifest, busy, "kill it mid-way and lose its rollback"), {
        extra: { reason: "update in progress", journal: busy },
        code: 1,
        caps,
      });
    }
  }
  const updaterService = manifest.updater?.container;

  // One `ps --services` per run; failure is fatal and framed, not a raw stderr
  // dump under a foxden prefix (audit 12 §5).
  let services: string[] | null = null;
  let psFailure: { code: number; stdout: string; stderr: string } | null = null;
  /** The service list, or null. Silent: `listServices` refuses. */
  const fetchServices = async (): Promise<string[] | null> => {
    if (services !== null) return services;
    const ps = await runner.run([...baseArgv, "ps", "--services"], { env, timeoutMs: QUICK_TIMEOUT_MS });
    if (ps.code !== 0) {
      psFailure = ps;
      return null;
    }
    services = ps.stdout.split("\n").map((l) => l.trim()).filter(Boolean);
    return services;
  };
  /** Either way of asking docker for the service list refuses in one frame:
   * the sentence, docker's own words indented under it, and one `→` row. */
  const framedListFailure = (reason: string, r: { code: number; stdout: string; stderr: string }): number => {
    const said = (r.stderr || r.stdout).trimEnd();
    return failJson(
      parsed.json,
      `foxden restart: docker could not list ${manifest.name}'s services.\n` +
        (said ? `  docker said:\n${said.split("\n").map((l) => `    ${l}`).join("\n")}\n` : "") +
        "  → foxden doctor   whether docker is running and the stack is installed",
      { extra: { reason, code: r.code }, code: r.code || 1, caps },
    );
  };
  const listServices = async (): Promise<{ services: string[] } | { code: number }> => {
    const listed = await fetchServices();
    if (listed === null) return { code: framedListFailure("compose ps failed", psFailure!) };
    return { services: listed };
  };

  let confirmedByPicker = false;
  // The whole stack is a row, not the silent default (a launcher click recreated
  // it unasked). Skipped under --dry-run.
  if (parsed.services === undefined && interactive && !parsed.json && !parsed.dryRun) {
    const listed = await listServices();
    if ("code" in listed) return listed.code;
    const picked = await ask.select({
      message: `Restart what on ${manifest.name} (${where})?`,
      options: [
        {
          value: WHOLE_STACK,
          label: `the whole ${manifest.name} stack`,
          // Blast radius in the row: the select IS the deliberate act.
          hint:
            listed.services.length > 0
              ? `all ${listed.services.length} services recreated on ${where}, down until the health gate passes`
              : `every service recreated on ${where}, down until the health gate passes`,
          // One service rarely fails alone; recreating the stack is the restart that settles it.
          recommended: true,
        },
        ...listed.services.map((svc) => ({
          value: svc,
          label: svc,
          hint: `recreated on ${where}, down until it is healthy`,
        })),
        // Last, and only when there is something to combine: the plural answer
        // is the rarer one, so it pays the extra keypress, not the common ones.
        ...(listed.services.length > 1
          ? [{ value: SEVERAL, label: "several services…", hint: "space to pick, enter to recreate them in one call" }]
          : []),
      ],
    });
    if (cancelled(picked)) return 130;
    if (picked === SEVERAL) {
      const many = await ask.multiselect({
        message: `Which services on ${manifest.name} (${where})?`,
        options: listed.services.map((svc) => ({
          value: svc,
          label: svc,
          hint: `recreated on ${where}, down until it is healthy`,
        })),
        required: true,
      });
      if (cancelled(many)) return 130;
      // `required` makes an empty submit clack's problem, not ours; a seam that
      // answers `[]` anyway must not read as "the whole stack".
      if (many.length === 0) {
        note("foxden restart: nothing picked, nothing recreated.", undefined, caps);
        return 0;
      }
      parsed.services = [...many];
    } else if (picked !== WHOLE_STACK) parsed.services = [picked];
    confirmedByPicker = true; // it came off the list: no second `ps`, no second question
  }

  if (parsed.services !== undefined && !confirmedByPicker) {
    const listed = await listServices();
    if ("code" in listed) return listed.code;
    // Every unknown name at once, steps.ts's batch-report style: fixing them one
    // refusal per run is three round-trips to a box to learn three typos.
    const unknown = parsed.services.filter((svc) => !listed.services.includes(svc));
    if (unknown.length > 0) {
      const known = listed.services.join(", ");
      const named = unknown.map((svc) => `"${svc}"`).join(", ");
      return failJson(
        parsed.json,
        `foxden restart: ${manifest.name} at ${installDir} has no service ${named}.\n` +
          (known
            ? `  → foxden restart <service>…   any of: ${known}\n`
            : "  → foxden status   nothing is defined here to restart; check the stack is installed at this install dir\n") +
          "  → foxden restart   recreate the whole stack instead",
        { extra: { reason: "unknown service", service: unknown[0], unknown, services: listed.services }, caps },
      );
    }
  }

  const target = parsed.services ? parsed.services.join(", ") : `the ${manifest.name} stack`;

  if (parsed.dryRun) {
    const listed = await listServices();
    if ("code" in listed) return listed.code;
    const affected = parsed.services ?? listed.services.filter((svc) => svc !== updaterService);
    if (parsed.json) {
      emitJson({ ok: true, dryRun: true, target, host: where, installDir, services: affected, wait: parsed.wait });
    } else {
      const glyph = caps.unicode ? "•" : "-";
      console.log(paint(caps, `foxden restart: preflight, would recreate ${target} on ${where}`, "accent"));
      console.log(`  ${glyph} box          ${where}`);
      console.log(`  ${glyph} install dir  ${installDir}`);
      console.log(`  ${glyph} recreates    ${affected.length > 0 ? affected.join(", ") : "(docker lists no services)"}`);
      if (parsed.services === undefined && updaterService && listed.services.includes(updaterService)) {
        console.log(`  ${glyph} then         ${updaterService}, recreated only if its settings in .env changed (foxden restart ${updaterService} --product ${manifest.id} forces it)`);
      }
      console.log(`  ${glyph} health gate  ${parsed.wait ? manifest.health.url : "not awaited (--no-wait)"}`);
      console.log(paint(caps, "foxden restart: --dry-run: nothing was recreated.", "dim"));
    }
    return 0;
  }

  // No terminal is not consent: a pipe recreated production in silence (audit 05 §2).
  if (!confirmedByPicker && !parsed.yes && !caps.yes) {
    const gate = await confirmGate({
      canAsk: interactive && !parsed.json,
      ask,
      question: `Recreate ${target} on ${where} (${installDir})? It is down until the health gate passes.`,
      declined: "foxden restart: cancelled.",
      json: parsed.json,
      caps,
      refusal: `foxden restart: this would recreate ${target} on ${where} at ${installDir}`,
      hints: ["  → foxden restart --dry-run   see what it would recreate first"],
      extra: { target, host: where },
      role: "error",
    });
    if (gate !== "go") return gate;
  }

  // The M4 ladder (term/ladder.ts): recreate, then the health gate.
  const climb = ladder(
    caps,
    [
      { id: "recreate", label: `recreating ${target} on ${where}` },
      { id: "health", label: `waiting for ${manifest.health.url}` },
    ],
    termDeps,
  );
  climb.start("recreate");
  const upArgv = [...baseArgv, "up", "-d", "--force-recreate"];
  /** The whole stack's run, with the updater among its services: it is brought up to `.env` after the rest. */
  let updaterInStack = false;
  // `up -d --force-recreate web worker`: compose recreates both in one call, so
  // one health gate covers what used to be two runs and two windows of downtime.
  if (parsed.services !== undefined) upArgv.push(...parsed.services);
  else if (updaterService) {
    // `config --services`, not `ps`: a stopped service is still part of the stack.
    const config = await runner.run([...baseArgv, "config", "--services"], { env, timeoutMs: QUICK_TIMEOUT_MS });
    if (config.code !== 0) {
      climb.fail("recreate", `docker could not list ${manifest.name}'s services`);
      return framedListFailure("compose config failed", config);
    }
    const listed = config.stdout.split("\n").map((l) => l.trim()).filter((svc) => svc !== "");
    updaterInStack = listed.includes(updaterService);
    upArgv.push(...listed.filter((svc) => svc !== updaterService));
  }
  const up = await runner.run(upArgv, { env });
  if (up.code !== 0) {
    climb.fail("recreate", `docker could not recreate ${target} on ${where}`);
    // Framed and attributed, not a raw stderr dump (audit 12 §5).
    const said = (up.stderr || up.stdout).trimEnd();
    return failJson(
      parsed.json,
      `foxden restart: docker could not recreate ${target} on ${where}.\n` +
        (said ? `  docker said:\n${said.split("\n").map((l) => `    ${l}`).join("\n")}\n` : "") +
        "  → foxden doctor   what on this box is stopping the stack coming up",
      { extra: { target, code: up.code }, code: up.code || 1, caps },
    );
  }

  // The updater reads `.env` only when it starts, so a value changed since (a restore's or a `config set`'s) left
  // it deaf to the app (recovery drill: doctor's "the updater did not answer" until a restart by hand).
  // Plain `up -d`, never --force-recreate: compose recreates it only when its settings differ from what it runs
  // with, and the journal is asked again first, since an update can start at any hour and the updater owns its
  // rollback. Left as it was, the run says so and how to apply it.
  let updaterLeft: string | null = null;
  if (updaterInStack && updaterService) {
    const busyNow = await updateInFlight(runner, fs, manifest, installDir);
    const brought = busyNow ? null : await runner.run([...baseArgv, "up", "-d", "--no-deps", updaterService], { env });
    if (busyNow) updaterLeft = `an update started meanwhile (${busyNow.state})`;
    else if (brought && brought.code !== 0) updaterLeft = `docker could not bring it up on the current .env (exit ${brought.code})`;
  }
  const updaterDoc = updaterLeft ? { updaterLeft } : {};
  const tellUpdater = (): void => {
    if (!updaterLeft || parsed.json) return;
    note(
      paint(
        caps,
        `foxden restart: ${updaterService} was left as it was, ${updaterLeft}; it reads .env only when it starts.\n` +
          `  → foxden restart ${updaterService} --product ${manifest.id}   once \`foxden status\` shows no update running`,
        "warn",
      ),
      undefined,
      caps,
    );
  };

  climb.done("recreate");

  if (!parsed.wait) {
    climb.skip("health", "not awaited (--no-wait)");
    if (parsed.json) emitJson({ ok: true, target, healthy: null, ...updaterDoc });
    else {
      console.log(`${paint(caps, symbol(caps, "ok"), "ok")} ${target} recreated (health not awaited)`);
      tellUpdater();
    }
    return 0;
  }

  // The health gate: any failure resets the streak, so a flapping service runs the
  // clock out instead of being caught mid-flap and called healthy.
  const attempts = Math.ceil(HEALTH_TIMEOUT_MS / HEALTH_POLL_MS);
  const waiting = (attempt: number): string => `waiting for ${manifest.health.url} (attempt ${attempt}/${attempts})`;
  const health = await waitHealthy(fetchImpl, manifest.health.url, manifest.health.versionField, {
    consecutive: HEALTH_CONSECUTIVE_OK,
    intervalMs: HEALTH_POLL_MS,
    timeoutMs: HEALTH_TIMEOUT_MS,
    fetchTimeoutMs: HEALTH_FETCH_TIMEOUT_MS,
    sleep,
    now,
    onAttempt: (attempt) => (attempt === 1 ? climb.start("health", waiting(attempt)) : climb.update("health", waiting(attempt))),
  });
  const { healthy } = health;
  const seconds = Math.round(health.elapsedMs / 1000);
  if (healthy) climb.done("health", `${manifest.health.url} answered  (${seconds}s)`);
  else climb.fail("health", `${manifest.health.url} did not answer within ${Math.round(HEALTH_TIMEOUT_MS / 1000)}s`);

  if (parsed.json) {
    emitJson({ ok: healthy, target, healthy, version: health.version, seconds, ...updaterDoc });
    return healthy ? 0 : 1;
  }
  tellUpdater();
  if (healthy) {
    const version = health.version ? paint(caps, `  serving ${health.version}`, "dim") : "";
    console.log(`${paint(caps, symbol(caps, "ok"), "ok")} ${target} is back, healthy after ${seconds}s${version}`);
    return 0;
  }
  console.log(
    `${paint(caps, symbol(caps, "fail"), "error")} ${target} recreated, but ${manifest.health.url} did not answer within ${Math.round(HEALTH_TIMEOUT_MS / 1000)}s`,
  );
  // Never guess the service name (audit 12 §14: `foxden logs app` was hardcoded);
  // a failed listing leaves the bare command, which asks on a terminal.
  let logsTarget = parsed.services?.[0];
  if (logsTarget === undefined) {
    const known = (await fetchServices()) ?? [];
    // No manifest names the service behind the health URL: `app` if compose has one,
    // else the first listed.
    logsTarget = known.find((s) => s === "app") ?? known[0];
  }
  console.log(
    paint(
      caps,
      `  → foxden logs${logsTarget ? ` ${logsTarget}` : ""}   the container is up, the app inside it is not`,
      "dim",
    ),
  );
  return 1;
}
