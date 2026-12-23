/**
 * `foxden restart [service…]`: bring the stack (or named services) back up on
 * the current `.env`, then wait for the health gate.
 * `up -d --force-recreate`, NOT `compose restart`: the latter keeps the old
 * container and its old environment, so a `foxden settings set` would look applied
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
 * Nothing is recreated while the box updater is mid-update of this product: it
 * owns that update's rollback. The updater is no service of the stack (one
 * container serves the whole box) and reads `.env` on every request, so a
 * restart has nothing to bring up after the stack.
 */
import { QUICK_TIMEOUT_MS } from "../ports/runner.ts";
import { plainName } from "../catalog.ts";
import { productOrRefuse } from "../product.ts";
import { handDeployedNote, presentComposeFiles, productCompose } from "../stack/compose.ts";
import { programHealth, readSuiteStatus, SUITE_PROGRAMS, suiteProduct, suiteRestartArgv, type SuiteProduct } from "../stack/suite-container.ts";
import type { Manifest } from "../manifest/schema.ts";
import type { CommandRunner } from "../ports/runner.ts";
import type { Capabilities } from "../term/capabilities.ts";
import { refuseOnLaptop } from "./laptop.ts";
import { askIf, notInstalledRefusal, resolveProduct, rootedAt } from "./resolve-product.ts";
import { withRunnerGuard } from "./runner-failure.ts";
import { processCapabilities, type Env } from "../term/capabilities.ts";
import { waitHealthy } from "../adapters/health.ts";
import { emitJson, failJson, note } from "../term/json.ts";
import { emitHelp, flagFailure } from "../term/usage.ts";
import { ladder } from "../term/ladder.ts";
import { motion } from "../term/motion.ts";
import { paint, symbol, whereLine } from "../term/render.ts";
import { clackAsk, confirmGate } from "../term/ask.ts";
import { busyMessage, updateInFlight } from "./update-busy.ts";
import type { OperateDeps } from "./deps.ts";
import { sleep as defaultSleep } from "../term/sleep.ts";

const USAGE = [
  "foxden restart: usage: foxden restart [app] [service...] [--yes] [--dry-run] [--no-wait]",
  "",
  "Starts an app again and waits until it answers. Nothing it holds is lost; it is away for about a minute.",
  "",
  "  foxden restart customers            the whole app",
  "  foxden restart customers worker     one part of it (foxden restart customers --dry-run lists them)",
  "",
  "Options",
  "  --yes                               do not ask first",
  "  --dry-run                           say what would be restarted, and restart nothing",
  "  --no-wait                           do not wait until it answers",
  "  --json, --install-dir <dir>",
].join("\n");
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
  const resolved = await resolveProduct(args, fs, runEnv, askIf(interactive, deps.ask), runner);
  if (!resolved.ok) {
    if (resolved.cancelled) return 130;
    return failJson(parsed.json, resolved.error, { caps });
  }
  const manifest = rootedAt(resolved.manifest, parsed.installDir);

  const installDir = parsed.installDir ?? manifest.installDir;
  // The one refusal helper: a bare note carried no `error`, `hints` or `→`.
  if (!(await fs.exists(`${installDir}/.env`))) {
    // Not installed on its own, but perhaps a program in the suite container: restart that program, not the container.
    if (parsed.installDir === undefined && SUITE_PROGRAMS[manifest.id] !== undefined) {
      const suite = await suiteProduct(runner, manifest.id);
      if (suite !== null && suite.programs.length > 0) {
        return restartInSuite({ parsed, manifest, suite, runner, caps, interactive, ask, where: product.target.host ?? "this server", sleep, now });
      }
    }
    return failJson(parsed.json, notInstalledRefusal("restart", manifest, installDir, resolved.defaulted && parsed.installDir === undefined), {
      code: 3,
      extra: { installed: false },
      caps,
    });
  }

  const files = await presentComposeFiles(fs, installDir, manifest);
  const handDeployed = handDeployedNote(manifest, files);
  if (handDeployed && !parsed.json) note(paint(caps, handDeployed, "dim"), undefined, caps);
  // Alone, the product's own project; inside the suite project, the suite's argv narrowed to this product's services.
  const pc = await productCompose(fs, installDir, manifest, files.present);
  const env = pc.env;
  const baseArgv = pc.base;

  // A saved connection aims this command invisibly; naming the box at every ask is
  // what makes a wrong one visible (audit 05 §2).
  const where = product.target.host ?? "this server";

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
    const listed = ps.stdout.split("\n").map((l) => l.trim()).filter(Boolean);
    // In the suite project `ps` lists every product's services: keep this product's, under the names a person types.
    services = pc.services === null ? listed : listed.filter((svc) => pc.services!.includes(svc)).map(pc.fromSuite);
    return services;
  };
  /** Either way of asking docker for the service list refuses in one frame:
   * the sentence, docker's own words indented under it, and one `→` row. */
  const framedListFailure = (reason: string, r: { code: number; stdout: string; stderr: string }): number => {
    const said = (r.stderr || r.stdout).trimEnd();
    return failJson(
      parsed.json,
      `foxden restart: docker could not list ${manifest.title}'s services.\n` +
        (said ? `  docker said:\n${said.split("\n").map((l) => `    ${l}`).join("\n")}\n` : "") +
        "  → foxden status --full   whether docker is running and the stack is installed",
      { extra: { reason, code: r.code }, code: r.code || 1, caps },
    );
  };
  const listServices = async (): Promise<{ services: string[] } | { code: number }> => {
    const listed = await fetchServices();
    if (listed === null) return { code: framedListFailure("compose ps failed", psFailure!) };
    return { services: listed };
  };

  if (parsed.services !== undefined) {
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
        `foxden restart: ${manifest.title} at ${installDir} has no service ${named}.\n` +
          (known
            ? `  → foxden restart <service>…   any of: ${known}\n`
            : "  → foxden status   nothing is defined here to restart; check the stack is installed at this install dir\n") +
          "  → foxden restart   recreate the whole stack instead",
        { extra: { reason: "unknown service", service: unknown[0], unknown, services: listed.services }, caps },
      );
    }
  }

  const name = plainName(manifest.id);
  const target = parsed.services ? `${parsed.services.join(", ")} of ${name}` : name;
  /** The same, as the document has always said it. */
  const inDoc = parsed.services ? parsed.services.join(", ") : `the ${manifest.name} stack`;

  if (parsed.dryRun) {
    const listed = await listServices();
    if ("code" in listed) return listed.code;
    const affected = parsed.services ?? listed.services;
    if (parsed.json) {
      emitJson({ ok: true, dryRun: true, target: inDoc, host: where, installDir, services: affected, wait: parsed.wait });
    } else {
      const glyph = caps.unicode ? "•" : "-";
      console.log(paint(caps, `foxden restart: preflight, would recreate ${target} on ${where}`, "accent"));
      console.log(`  ${glyph} server          ${where}`);
      console.log(`  ${glyph} install dir  ${installDir}`);
      console.log(`  ${glyph} recreates    ${affected.length > 0 ? affected.join(", ") : "(docker lists no services)"}`);
      console.log(`  ${glyph} health gate  ${parsed.wait ? manifest.health.url : "not awaited (--no-wait)"}`);
      console.log(paint(caps, "foxden restart: --dry-run: nothing was recreated.", "dim"));
    }
    return 0;
  }

  // No terminal is not consent: a pipe recreated production in silence (audit 05 §2).
  if (!parsed.yes && !caps.yes) {
    const gate = await confirmGate({
      canAsk: interactive && !parsed.json,
      ask,
      question: `Restart ${target}? It is away until it answers again, usually under a minute.`,
      initialValue: true,
      declined: "Nothing was restarted.",
      json: parsed.json,
      caps,
      refusal: `foxden restart: this restarts ${target} on ${where}`,
      extra: { target: inDoc, host: where },
      role: "error",
    });
    if (gate !== "go") return gate;
  }

  // The M4 ladder (term/ladder.ts): recreate, then the health gate.
  const climb = ladder(
    caps,
    [
      { id: "recreate", label: `restarting ${target}` },
      { id: "health", label: `waiting for ${name} to answer` },
    ],
    termDeps,
  );
  climb.start("recreate");
  const upArgv = [...baseArgv, "up", "-d", "--force-recreate"];
  // `up -d --force-recreate web worker`: compose recreates both in one call, so
  // one health gate covers what used to be two runs and two windows of downtime.
  if (parsed.services !== undefined) upArgv.push(...parsed.services.map(pc.toSuite));
  // Never the whole suite: "the stack" is this product's services.
  else if (pc.services !== null) upArgv.push(...pc.services);
  const up = await runner.run(upArgv, { env });
  if (up.code !== 0) {
    climb.fail("recreate", `docker could not recreate ${target} on ${where}`);
    // Framed and attributed, not a raw stderr dump (audit 12 §5).
    const said = (up.stderr || up.stdout).trimEnd();
    return failJson(
      parsed.json,
      `foxden restart: docker could not recreate ${target} on ${where}.\n` +
        (said ? `  docker said:\n${said.split("\n").map((l) => `    ${l}`).join("\n")}\n` : "") +
        "  → foxden status --full   what on this server is stopping the stack coming up",
      { extra: { target: inDoc, code: up.code }, code: up.code || 1, caps },
    );
  }

  climb.done("recreate");

  if (!parsed.wait) {
    climb.skip("health", "not awaited (--no-wait)");
    if (parsed.json) emitJson({ ok: true, target: inDoc, healthy: null });
    else {
      console.log(`${paint(caps, symbol(caps, "ok"), "ok")} ${target} recreated (health not awaited)`);
    }
    return 0;
  }

  // The health gate: any failure resets the streak, so a flapping service runs the
  // clock out instead of being caught mid-flap and called healthy.
  climb.start("health", "waiting for it to answer");
  const health = await waitHealthy(fetchImpl, manifest.health.url, manifest.health.versionField, {
    consecutive: HEALTH_CONSECUTIVE_OK,
    intervalMs: HEALTH_POLL_MS,
    timeoutMs: HEALTH_TIMEOUT_MS,
    fetchTimeoutMs: HEALTH_FETCH_TIMEOUT_MS,
    sleep,
    now,
  });
  const { healthy } = health;
  const seconds = Math.round(health.elapsedMs / 1000);
  if (healthy) climb.done("health", `it answers  (${seconds}s)`);
  else climb.fail("health", `it did not answer within ${Math.round(HEALTH_TIMEOUT_MS / 1000)}s`);

  if (parsed.json) {
    emitJson({ ok: healthy, target: inDoc, healthy, version: health.version, seconds });
    return healthy ? 0 : 1;
  }
  if (healthy) {
    console.log(`${paint(caps, symbol(caps, "ok"), "ok")} ${target} is back, after ${seconds}s`);
    return 0;
  }
  console.log(
    `${paint(caps, symbol(caps, "fail"), "error")} ${target} was started again, but does not answer (${manifest.health.url}, ${Math.round(HEALTH_TIMEOUT_MS / 1000)}s)`,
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

/** Restarting a product that runs in the suite container: the supervisor restarts that product's programs (all of
 * them, or the ones named) and every other product keeps serving. Then the supervisor's own status is the health
 * gate: each program back, counted as restarted, and answering its health check. */
async function restartInSuite(input: {
  parsed: ParsedArgs;
  manifest: Manifest;
  suite: SuiteProduct;
  runner: CommandRunner;
  caps: Capabilities;
  interactive: boolean;
  ask: NonNullable<RestartDeps["ask"]>;
  where: string;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}): Promise<number> {
  const { parsed, manifest, suite, runner, caps, interactive, ask, where, sleep, now } = input;
  const valid = suite.programs.map((p) => p.name);
  const unknown = (parsed.services ?? []).filter((svc) => !valid.includes(svc));
  if (unknown.length > 0) {
    return failJson(
      parsed.json,
      `foxden restart: the suite container on ${where} runs no program ${unknown.map((u) => `"${u}"`).join(", ")} for ${manifest.title}.\n` +
        `  → foxden restart ${manifest.word} <program>…   any of: ${valid.join(", ")}`,
      { extra: { reason: "unknown service", unknown, services: valid }, caps },
    );
  }
  const programs = parsed.services ?? valid;
  const target = programs.join(", ");
  if (!parsed.json && !caps.quiet) note(whereLine(caps, { product: manifest.title, box: where, container: suite.container }), undefined, caps);
  if (parsed.dryRun) {
    if (parsed.json) emitJson({ ok: true, dryRun: true, layout: "suite", target, host: where, container: suite.container, services: programs, wait: parsed.wait });
    else {
      console.log(paint(caps, `foxden restart: would restart ${target} inside ${suite.container}; every other app keeps running.`, "action"));
      console.log(paint(caps, "foxden restart: --dry-run: nothing was restarted.", "dim"));
    }
    return 0;
  }
  if (!parsed.yes && !caps.yes) {
    const gate = await confirmGate({
      canAsk: interactive && !parsed.json,
      ask,
      question: `Restart ${target} inside ${suite.container} on ${where}? ${manifest.title} is down until it answers again; the other apps keep running.`,
      declined: "Nothing was restarted.",
      json: parsed.json,
      caps,
      refusal: `foxden restart: this would restart ${target} inside ${suite.container} on ${where}`,
      hints: ["  → foxden restart --dry-run   see what it would restart first"],
      extra: { target, host: where },
      role: "error",
    });
    if (gate !== "go") return gate;
  }
  const before = new Map(suite.programs.map((p) => [p.name, p.restarts]));
  for (const program of programs) {
    if (!parsed.json) note(paint(caps, `restarting ${program} inside ${suite.container}`, "action"), undefined, caps);
    const res = await runner.run(suiteRestartArgv(suite.container, program), { timeoutMs: QUICK_TIMEOUT_MS });
    if (res.code !== 0) {
      const said = (res.stderr || res.stdout).trimEnd();
      return failJson(
        parsed.json,
        `foxden restart: the suite's supervisor did not take the restart of ${program}.\n` +
          (said ? `  it said:\n${said.split("\n").map((l) => `    ${l}`).join("\n")}\n` : "") +
          `  → foxden status ${manifest.word}   what the supervisor reports`,
        { extra: { target: program, code: res.code }, code: res.code || 1, caps },
      );
    }
  }
  if (!parsed.wait) {
    if (parsed.json) emitJson({ ok: true, layout: "suite", target, healthy: null });
    else console.log(`${paint(caps, symbol(caps, "ok"), "ok")} asked for ${target} to restart (health not awaited)`);
    return 0;
  }
  const started = now();
  let healthy = false;
  while (now() - started < HEALTH_TIMEOUT_MS) {
    await sleep(HEALTH_POLL_MS);
    const latest = await readSuiteStatus(runner, suite.container);
    const mine = (latest ?? []).filter((p) => programs.includes(p.name));
    if (mine.length === programs.length && mine.every((p) => p.restarts > (before.get(p.name) ?? 0) && programHealth(p) === "ok")) {
      healthy = true;
      break;
    }
  }
  const seconds = Math.round((now() - started) / 1000);
  if (parsed.json) {
    emitJson({ ok: healthy, layout: "suite", target, healthy, seconds });
    return healthy ? 0 : 1;
  }
  if (healthy) {
    console.log(`${paint(caps, symbol(caps, "ok"), "ok")} ${target} is back, after ${seconds}s`);
    return 0;
  }
  console.log(`${paint(caps, symbol(caps, "fail"), "error")} ${target} did not come back within ${Math.round(HEALTH_TIMEOUT_MS / 1000)}s`);
  console.log(paint(caps, `  → foxden logs ${manifest.word}   what it said while starting`, "dim"));
  return 1;
}
