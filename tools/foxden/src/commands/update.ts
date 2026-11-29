/**
 * `foxden update`: drives the suite's updater sidecar, packages/updater
 * (architecture notes decision D). Refuses rather than falling back to `compose pull && up -d`: a weaker
 * guarantee that looks identical from outside is worse than a refusal (§4.7).
 * With no `--tag`, resolves `:latest`'s commit sha against the box's registry (the sidecar takes
 * only 40-hex tags); `--tag latest` is refused so the operator sees which sha ran.
 *
 * Every ending that applies a build emits, under `--json`, one document of the
 * same shape: `{ok, product, host, current, target, changed, dryRun?, steps?,
 * journal?}`, plus `error`/`hints` on a failure, which always goes through
 * `failJson`. `--auto`'s two endings are a different question and say so in
 * their own shape (update-auto.ts).
 */
import { pullPair, resolveLatestSha } from "../adapters/ghcr.ts";
import { probeHealth } from "../adapters/health.ts";
import { LocalRunner } from "../adapters/local-runner.ts";
import { readEnvValues } from "../env/parse.ts";
import { productOrRefuse } from "../product.ts";
import { refuseOnLaptop } from "./laptop.ts";
import { askIf, productFlag, resolveProduct, resolveProducts, rootedAt } from "./resolve-product.ts";
import { updateAll, type UpdateOutcome } from "./update-all.ts";
import { busyRestartRefusal } from "./update-busy.ts";
import { loginRefusal } from "./update-login.ts";
import { applyStackSync, describeSync, hasWork, planStackSync, repairCronConf, repairedCronConf, revertStackFiles, syncJson, type StackSyncPlan } from "./update-stack.ts";
import { UPDATE_PROMISE } from "@codefox/shared/updates/words.ts";
import { AUTO_UPDATE_KEY, autoStatus, autoStatusAll, setAutoUpdate } from "./update-auto.ts";
import { RealFs, type FsPort } from "../ports/fs.ts";
import type { CommandRunner } from "../ports/runner.ts";
import {
  ARCTIC_APP_ID,
  GAVE_UP_STATES,
  TAG_PATTERN,
  buildApplyRequest,
  deliverViaExec,
  inFlight,
  status,
  updaterBusy,
  journalWords,
  shortTag,
  updaterContainerName,
  type UpdaterJournal,
} from "../updater/client.ts";
import { anyGap, describeGaps, enableSidecar, profileList, sidecarOnOtherBuild, sleep, type UpdaterGaps } from "../updater/enable.ts";
import { hex32 } from "./init/plan.ts";
import { NOT_READY_EXIT_CODE, withRunnerGuard } from "./runner-failure.ts";
import { emitJson, failJson, note } from "../term/json.ts";
import { emitHelp, flagFailure } from "../term/usage.ts";
import { stripEscapes } from "../term/untrusted.ts";
import { servedSentence, servedStamp, stampJson } from "../stamp.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { ladder, type Ladder } from "../term/ladder.ts";
import { statusLine, type StatusLine } from "../term/live.ts";
import { motion } from "../term/motion.ts";
import { cancelled, clackAsk, type Ask } from "../term/ask.ts";

const USAGE = [
  "foxden update: usage: foxden update [--product <id>] [--tag <40-hex-sha>] [--auto [on|off|status]] [--all] [--no-self] [--yes] [--dry-run] [--json] [--install-dir <dir>]",
  "  foxden update                 resolve the newest image, show current → target, ask, then apply (with this foxden's compose files and any new .env keys)",
  "  foxden update --dry-run       say what would change and stop; nothing is pulled, nothing restarts",
  "  foxden update --yes           the same without the question (a pipe or --json never asks)",
  "  foxden update --tag <sha>     a specific build, on the files already on the box (with automatic updates on, it is held there until a newer build is published)",
  "  foxden update --all           this binary first, then every product installed on the box",
  "  foxden update --all --no-self skip the binary check and update the products from this one",
  "  foxden update --auto on       check hourly and apply each newer build the same way (off: only when you run it)",
  "  foxden update --auto          whether automatic updates are on, and what the last check decided",
  "  foxden update --all --auto on switch automatic updates for every product on the box",
].join("\n");
const HEALTH_TIMEOUT_MS = 3_000;

const POLL_INTERVAL_DEFAULT_MS = 5_000;
const MAX_UNREACHABLE_POLLS = 5;
const MAX_POLL_ITERATIONS = 720; // safety cap: real terminal states arrive long before this

/** The sidecar's four phases as the M4 ladder's rungs (term/ladder.ts); `verifying`
 * shows as `health`, and `starting` has no rung: it starts `pull`. */
const PHASES: ReadonlyArray<{ state: UpdaterJournal["state"]; id: string; label: string }> = [
  { state: "pulling", id: "pull", label: "pull" },
  { state: "snapshotting", id: "snapshot", label: "snapshot" },
  { state: "applying", id: "apply", label: "apply" },
  { state: "verifying", id: "health", label: "health" },
];

/** The rung a forward state lands on, or -1 for a state off the route. */
function phaseIndex(state: UpdaterJournal["state"]): number {
  if (state === "starting") return 0;
  return PHASES.findIndex((p) => p.state === state);
}

export interface UpdateDeps {
  runner?: CommandRunner;
  fs?: FsPort;
  /** This machine's filesystem and runner, for `--all`'s release check: the
   * box's are `fs`/`runner`. Default: the injected pair, else the real one. */
  localFs?: FsPort;
  localRunner?: CommandRunner;
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
  now?: () => number;
  /** Test seam: the prompts. */
  ask?: Ask;
  /** Forces the interactive path on or off (defaults to the terminal). */
  interactive?: boolean;
  /** Overrides `caps.platform`: the laptop refusal. */
  platform?: string;
  /** Env this run sees; threaded from `main`, never the process (plan §10b). */
  env: Env;
  /** Terminal resolved once in `main`, or pinned by a test; the ladder's and
   * spinner's writer travels with it. */
  caps?: Capabilities;
  write?: (s: string) => void;
  /** Told how an exit-0 run ended: `--all`'s summary, which an exit code cannot give. */
  onOutcome?: (outcome: UpdateOutcome) => void;
}

interface ParsedArgs {
  tag?: string;
  auto?: string;
  json: boolean;
  dryRun: boolean;
  installDir?: string;
  all: boolean;
  noSelf: boolean;
}

function parseArgs(args: string[]): ParsedArgs {
  const parsed: ParsedArgs = { json: false, dryRun: false, all: false, noSelf: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--tag") {
      parsed.tag = args[++i];
    } else if (arg === "--auto") {
      parsed.auto = args[++i];
    } else if (arg === "--json") {
      parsed.json = true;
    } else if (arg === "--dry-run") {
      parsed.dryRun = true;
    } else if (arg === "--all") {
      parsed.all = true;
    } else if (arg === "--no-self") {
      parsed.noSelf = true;
    } else if (arg === "--install-dir") {
      parsed.installDir = args[++i];
    } else if (arg === "--product") {
      i++; // consumed by resolveProduct
    }
  }
  return parsed;
}

/** `--auto` alone is a question, `--auto status`: spelled out here so the flag
 * check, which wants every valued flag to carry one, sees a value. */
function withAutoValue(args: string[]): string[] {
  const i = args.indexOf("--auto");
  if (i === -1) return args;
  const next = args[i + 1];
  if (next !== undefined && !next.startsWith("-")) return args;
  return [...args.slice(0, i + 1), "status", ...args.slice(i + 1)];
}

export async function run(args: string[], deps: UpdateDeps): Promise<number> {
  return withRunnerGuard("foxden update", args, deps.caps ?? processCapabilities(args, deps.env), () => runUpdate(args, deps));
}

async function runUpdate(rawArgs: string[], deps: UpdateDeps): Promise<number> {
  const args = withAutoValue(rawArgs);
  const pollIntervalMs = deps.pollIntervalMs ?? POLL_INTERVAL_DEFAULT_MS;
  const now = deps.now ?? Date.now;
  const runEnv = deps.env;
  const caps = deps.caps ?? processCapabilities(args, runEnv);

  const product = productOrRefuse(args, caps, runEnv);
  if (!product) return 2;
  const parsed = parseArgs(product.rest);
  if (args.includes("--help") || args.includes("-h")) {
    return emitHelp(args, "update", USAGE, caps);
  }
  // Bad argv is bad on every platform, so the flag check precedes the laptop
  // refusal: on a Mac both exited the same code (audit 12 §B1, 13 §F10 edge 3).
  const badFlag = flagFailure("foxden update", args, caps, {
    // In USAGE and parseArgs; without it the flag check refuses a documented flag.
    boolean: ["--dry-run", "--all", "--no-self"],
    valued: ["--tag", "--auto", "--install-dir"],
    positionals: 0,
  });
  if (badFlag !== null) return badFlag;
  const refused = refuseOnLaptop({
    command: "foxden update",
    verb: "updates the products on",
    target: product.target,
    injectedRunner: deps.runner !== undefined,
    json: parsed.json,
    platform: deps.platform ?? caps.platform,
    caps,
    env: runEnv,
  });
  if (refused !== null) return refused;
  if (parsed.auto !== undefined && parsed.auto !== "on" && parsed.auto !== "off" && parsed.auto !== "status") {
    return failJson(parsed.json, `foxden update: --auto takes on, off or status, not "${parsed.auto}".`, { caps });
  }
  if (parsed.auto !== undefined && parsed.tag !== undefined) {
    return failJson(parsed.json, "foxden update: --auto switches automatic updates; it applies no build, so it takes no --tag.", { caps });
  }
  if (parsed.noSelf && !parsed.all) {
    return failJson(parsed.json, "foxden update: --no-self skips the binary check that --all makes; on its own it means nothing.\n  → foxden update --all --no-self   update every product from this binary", { caps });
  }
  const runner = deps.runner ?? product.target.runner;
  const fs = deps.fs ?? product.target.fs;
  const fetchImpl = deps.fetchImpl ?? product.target.fetchImpl;
  const interactive = deps.interactive ?? caps.interactive;
  // term/motion.ts is the one predicate: `caps` cannot see `--no-anim`.
  const allowMotion = motion(caps, args, runEnv);
  const termDeps = { ...(deps.write ? { write: deps.write } : {}), ...(deps.now ? { now: deps.now } : {}) };
  const ask = deps.ask ?? clackAsk;
  const host = product.target.host ?? null;

  if (parsed.all) {
    // `--product` and `--all` name different intents, and `--tag` is one
    // product's commit sha: neither is a thing to guess at across a box.
    if (productFlag(args) !== undefined) {
      return failJson(parsed.json, "foxden update: --all is every installed product; drop --product to use it.", { caps });
    }
    if (parsed.tag !== undefined) {
      return failJson(parsed.json, "foxden update: --tag names one product's build, so it cannot be applied to --all. Update that product on its own.", { caps });
    }
    if (parsed.installDir !== undefined) {
      return failJson(parsed.json, "foxden update: --install-dir names one product's directory; with --all each one is found on the box.", { caps });
    }
    if (parsed.auto === "status") {
      const every = await resolveProducts([], fs, runEnv);
      if (!every.ok) return failJson(parsed.json, every.error, { caps });
      if (every.defaulted) return failJson(parsed.json, "foxden update: no product is installed on this server.\n  → foxden init   install one first", { caps });
      return autoStatusAll({ manifests: every.manifests, fs, caps, json: parsed.json });
    }
    return updateAll({
      // Its own flags removed, everything else forwarded verbatim: --yes,
      // --dry-run, --json, --auto and --no-anim mean the same thing per product.
      passThrough: args.filter((a) => a !== "--all" && a !== "--no-self"),
      fs,
      runner,
      localFs: deps.localFs ?? deps.fs ?? new RealFs(),
      localRunner: deps.localRunner ?? deps.runner ?? new LocalRunner(runEnv),
      caps,
      env: runEnv,
      json: parsed.json,
      dryRun: parsed.dryRun,
      skipSelf: parsed.noSelf,
      ...(parsed.auto === "on" || parsed.auto === "off" ? { auto: parsed.auto } : {}),
      interactive,
      ask,
      host,
      updateOne: (perProduct, onOutcome) => runUpdate(perProduct, { ...deps, onOutcome }),
    });
  }

  // `--auto` status with no product named, on a server with several: one line each, rather than a question.
  if (parsed.auto === "status" && parsed.installDir === undefined && productFlag(args) === undefined) {
    const every = await resolveProducts(args, fs, runEnv);
    if (every.ok && !every.defaulted && every.manifests.length > 1) {
      return autoStatusAll({ manifests: every.manifests, fs, caps, json: parsed.json });
    }
  }

  const resolved = await resolveProduct(args, fs, runEnv, askIf(interactive, deps.ask));
  if (!resolved.ok) {
    if (resolved.cancelled) return 130;
    return failJson(parsed.json, resolved.error, { caps });
  }
  const manifest = rootedAt(resolved.manifest, parsed.installDir);

  // Optional in the schema: no sidecar means no snapshot/health-gate/rollback,
  // so refuse rather than pretend (§4.7).
  const updater = manifest.updater;
  if (!updater) {
    return failJson(
      parsed.json,
      `foxden update: ${manifest.name} ships no updater sidecar; foxden update only drives products that have one. Update ${manifest.name} with its own deploy workflow instead.`, { caps },
    );
  }

  const installDir = parsed.installDir ?? manifest.installDir;
  const envPath = `${installDir}/.env`;

  if (!(await fs.exists(envPath))) {
    // Nothing installed is "box not ready" (exit 3), not a wrong invocation (exit 2).
    const message = `foxden update: no .env at ${envPath}.\n  → foxden init   install ${manifest.name} on this box first`;
    failJson(parsed.json, message, { extra: { installed: false }, caps });
    return NOT_READY_EXIT_CODE;
  }
  const envText = await fs.readFile(envPath);
  const env = readEnvValues(envText);

  if (parsed.tag === "latest") {
    return failJson(parsed.json, "foxden update: the updater only accepts 40-hex commit tags; omit --tag to resolve latest's sha.", { caps });
  }

  // What stands between this box and the strong path: read-only: the .env it
  // already loaded, plus one `docker ps`. Enabling happens further down, behind
  // the same consent gate as the update itself; nothing is written yet.
  const profilesRaw = env.get("COMPOSE_PROFILES") ?? "";
  const container = updaterContainerName(manifest.stack.name, updater.container);
  const psResult = await runner.run(["docker", "ps", "--filter", `name=${container}`, "--format", "{{.Names}} {{.Image}}"]);
  const gaps: UpdaterGaps = {
    profile: !profileList(profilesRaw).includes("updater"),
    secret: (env.get(updater.secretEnv) ?? "").trim() === "",
    container: !(psResult.code === 0 && psResult.stdout.split("\n").map((l) => l.trim().split(/\s+/)[0]).includes(container)),
  };

  // The sidecar signs itself in with the pull pair from .env (packages/updater
  // config.sh) and skips the login when it is blank. The pair is optional: a
  // public image needs none, and a private one that is refused says so from
  // the registry's own answer, before anything on the box is touched.
  const pair = pullPair(manifest, env);
  const resolveLatest = () =>
    resolveLatestSha(manifest.images, pair.user, pair.token, fetchImpl, {
      ...(pair.userKey ? { usernameKey: pair.userKey } : {}),
      ...(pair.tokenKey ? { tokenKey: pair.tokenKey } : {}),
      registry: pair.registry,
    });
  // What the app SERVES, read once: the version its health endpoint reports.
  let servedOnce: ReturnType<typeof probeHealth> | undefined;
  const servedProbe = () => (servedOnce ??= probeHealth(fetchImpl, manifest.health.url, HEALTH_TIMEOUT_MS, manifest.health.versionField));
  const servedTag = () => servedProbe().then((served) => (served.version !== null && TAG_PATTERN.test(served.version) ? served.version : null));
  // The build the app says it is ("version 0.2.0.139, released ..."), when its image was stamped.
  const servedWords = () => servedProbe().then((served) => servedSentence(servedStamp(served.body)));

  if (parsed.auto === "status") {
    return autoStatus({ manifest, updater, env, gaps, runner, caps, json: parsed.json, host });
  }
  if (parsed.auto !== undefined) {
    return setAutoUpdate({
      on: parsed.auto === "on", manifest, updater, env, envPath, installDir, gaps,
      fs, runner, caps, json: parsed.json, dryRun: parsed.dryRun, host, pollIntervalMs,
      newSecret: hex32,
      served: servedTag,
      latest: async () => {
        const latest = await resolveLatest();
        return latest.ok ? latest.sha : null;
      },
      ...(deps.onOutcome ? { onOutcome: deps.onOutcome } : {}),
    });
  }
  let tag = parsed.tag;
  if (!tag) {
    const latest = await resolveLatest();
    if (!latest.ok) {
      return failJson(parsed.json, latest.error, { caps });
    }
    tag = latest.sha;
  }
  if (!TAG_PATTERN.test(tag)) {
    return failJson(parsed.json, `foxden update: "${tag}" is not a 40-hex commit sha.`, { caps });
  }
  // Known only now that the target is: a running sidecar from another build is
  // brought to this one before it is asked to apply it.
  gaps.image = psResult.code === 0 && sidecarOnOtherBuild(psResult.stdout, container, tag);
  const enableSteps = anyGap(gaps) ? describeGaps(gaps, updater.secretEnv) : [];

  // `current` is what the app SERVES: the version its health endpoint reports:
  // and `.env`'s `TAG` only stands in when the app does not answer. A stack rolled
  // by anything other than the sidecar (a deploy workflow exporting TAG for one
  // ssh session) leaves `.env` naming an older build, and reading the pin said
  // "current ed7839e" on a box serving 157a6fae. The sidecar already takes its
  // rollback target from the same endpoint (update.sh), so both halves now agree.
  const pinned = (env.get("TAG") ?? "").trim();
  const served = await servedTag();
  const current = served ?? pinned;
  const pinDrift = served !== null && TAG_PATTERN.test(pinned) && pinned !== served ? pinned : null;
  const upToDate = TAG_PATTERN.test(current) && current === tag;
  const where = host ?? "this box";
  const doc = { product: manifest.id, host, current: current || null, target: tag };
  // What an applied build also brings: this binary's compose files, and the .env keys the manifest has gained. Not when
  // the box is already on the build (nothing is applied), and not for a build the operator named with --tag: that is
  // a rollback or a pin as often as an upgrade, and this binary's files may be newer than the build it asks for.
  const sync: StackSyncPlan | null = upToDate || parsed.tag !== undefined ? null : await planStackSync({ fs, manifest, installDir, envText });
  const syncLines = sync ? describeSync(sync) : [];
  const syncDoc = sync && (syncLines.length > 0 || sync.skipped !== null) ? syncJson(sync) : {};
  const report = (outcome: UpdateOutcome) => deps.onOutcome?.(outcome);

  // Current, and nothing to turn on: there is nothing to do. Current WITH
  // gaps still turns the updater on: `--auto on` sends an operator here to
  // start the sidecar, and stopping at "already running" left it off.
  if (upToDate && enableSteps.length === 0) {
    // The one repair a current box still gets: Arctic's calendar-sync tick moved off the password-gated public address.
    // It restarts nothing, so it needs no question; --dry-run only says so.
    const cronRepaired = parsed.dryRun ? (await repairedCronConf(fs, manifest, installDir)) !== null : await repairCronConf(fs, manifest, installDir);
    if (parsed.json) emitJson({ ...doc, changed: false, ...(pinDrift ? { pinned: pinDrift } : {}), ...(cronRepaired ? { cronRepaired: true } : {}) });
    else {
      if (cronRepaired) {
        note(`foxden update: ${parsed.dryRun ? "would point" : "pointed"} the calendar-sync cron at the app's loopback address (the public one is behind the password gate).`, undefined, caps);
      }
      const words = await servedWords();
      note(`foxden update: ${manifest.name} is up to date: ${words ?? `build ${shortTag(tag)}`}.`, undefined, caps);
      if (pinDrift) note(`  .env still pins build ${shortTag(pinDrift)}; \`foxden config set TAG ${tag}\` makes the pin match.`, undefined, caps);
    }
    report("unchanged");
    return 0;
  }

  // --dry-run stops here: everything above resolved what WOULD happen, nothing
  // below is reversible.
  if (parsed.dryRun) {
    const from = current || "unknown";
    if (parsed.json) {
      emitJson({
        ...doc, dryRun: true, changed: true,
        ...(pinDrift ? { pinned: pinDrift } : {}),
        ...(enableSteps.length > 0 ? { steps: enableSteps } : {}),
        ...syncDoc,
      });
    } else {
      note(`foxden update --dry-run: ${manifest.name} on ${where}`, undefined, caps);
      const words = await servedWords();
      note(`  from  ${words ?? (from === "unknown" ? from : `build ${shortTag(from)}`)}`, undefined, caps);
      note(`  to    build ${shortTag(tag)}`, undefined, caps);
      if (pinDrift) note(`  pinned  build ${shortTag(pinDrift)}  (.env TAG, behind what is served)`, undefined, caps);
      for (const step of enableSteps) note(`  first    ${step}`, undefined, caps);
      for (const line of syncLines) note(`  stack    ${line}`, undefined, caps);
      note(
        upToDate
          ? "  → already on that build; `foxden update` would turn the updater on and restart nothing else."
          : "  → run `foxden update` to apply it.", undefined, caps,
      );
    }
    report("planned");
    return 0;
  }

  // Moving or re-keying a RUNNING sidecar recreates it, and a recreate
  // mid-update kills the sequence rolling the product: the one moment its
  // rollback matters. With automatic updates on, one can be running at any
  // time. The same build already under way is followed, not fought.
  // Rewriting the compose files and `.env` is the same kind of move: the running update reads them, and the files a
  // refused apply puts back would be the stale copies.
  const rewritesStack = sync !== null && hasWork(sync);
  let attached: UpdaterJournal | null = null;
  if (!gaps.container && (enableSteps.length > 0 || rewritesStack)) {
    const busy = await updaterBusy(runner, manifest, env);
    if (busy && busy.tag === tag) attached = busy;
    else if (busy) {
      const why = enableSteps.length > 0
        ? "and turning the updater on here would restart it underneath that update."
        : "and replacing its compose files here would change them underneath that update.";
      return failJson(
        parsed.json,
        busyRestartRefusal(manifest, busy, why, "foxden update"),
        { extra: { ...doc, changed: false, journal: busy }, code: 1, caps },
      );
    }
  }
  // Attaching means the enable steps do NOT run: every one of them recreates
  // or re-keys the sidecar mid-update. They are carried to the end instead of
  // dropped: "applied" over a sidecar still on the previous build is how a fix
  // to the updater itself never reaches a box.
  const pending = attached && enableSteps.length > 0 ? { stepsPending: enableSteps } : {};

  // No --yes: a launcher click applied latest to production unasked. Following
  // an update that is already running changes nothing, so it does not ask.
  if (!caps.yes && !attached) {
    // The release a person knows it by when the app reports one; the SHA is the fallback and the target's name.
    const fromWords = await servedWords();
    const from = fromWords ?? (TAG_PATTERN.test(current) ? `build ${shortTag(current)}` : current || "an unknown version");
    // The sidecar is switched on inside the same yes: two questions for one
    // intent is how an operator ends up agreeing to half a thing.
    const also =
      (enableSteps.length > 0 ? ` First, to turn the updater on: ${enableSteps.join(", ")}.` : "") +
      (sync && hasWork(sync) ? ` With it: ${syncLines.join("; ")}.` : "");
    const question = upToDate
      ? `Turn the updater on for ${manifest.name} on ${where}: ${enableSteps.join(", ")}? (${manifest.name} is already on build ${shortTag(tag)} and keeps running)`
      : `Update ${manifest.name} on ${where}: ${from} → build ${shortTag(tag)}? ${UPDATE_PROMISE}${also}`;
    if (interactive && !parsed.json) {
      const go = await ask.confirm({ message: question, initialValue: true });
      if (cancelled(go) || go !== true) {
        note("foxden update: not applied.", undefined, caps);
        report("declined");
        return 0;
      }
    } else {
      // A pipe is not a yes: scripted callers applied silently (audit 03 §8).
      const what = upToDate
        ? `this turns the updater on for ${manifest.name} on ${where} (${enableSteps.join(", ")})`
        : `this restarts ${manifest.name} on ${where} (${from} → build ${shortTag(tag)})`;
      return failJson(parsed.json, `foxden update: ${what}, and nothing here can confirm it.${also && !upToDate ? `\n  ${also.trim()}` : ""}\n` +
          "  → re-run with --yes to confirm, or run it on a terminal that can ask", { caps });
    }
  }

  const stackName = manifest.stack.name;

  // The files go in before the build is applied: the sidecar brings the new images up on whatever compose file is on
  // the box, so a service the new build needs has to be in it. The compose files come back if the build does not land.
  let stackWritten = false;
  if (sync && hasWork(sync) && !attached) {
    await applyStackSync(fs, installDir, sync, manifest.id);
    stackWritten = true;
    const written = sync.files.filter((f) => f.action === "write").length;
    if (!parsed.json) {
      note(
        `foxden update: ${written > 0 ? `wrote ${written} compose/stack ${written === 1 ? "file" : "files"}` : "no stack files changed"}` +
          `${sync.addedKeys.length > 0 ? `${written > 0 ? " and added" : ", added"} ${sync.addedKeys.join(", ")} to .env` : ""}` +
          `${sync.cronRepair ? ", and pointed the calendar-sync cron at the app's loopback address" : ""}.`,
        undefined, caps,
      );
    }
  }
  const putFilesBack = async (): Promise<void> => {
    if (stackWritten && sync) await revertStackFiles(fs, installDir, sync).catch(() => undefined);
  };
  if (!parsed.json) for (const line of syncLines.filter((l) => l.startsWith("needs a value"))) note(`foxden update: ${line}`, undefined, caps);

  let secret = (env.get(updater.secretEnv) ?? "").trim();
  if (enableSteps.length > 0 && !attached) {
    const line = statusLine(caps, "turning the updater on", { ...termDeps, motion: allowMotion });
    // TAG is the build being applied, not the one .env pins: every build job
    // publishes the updater at its own commit (.github/actions/build-updater),
    // so the sidecar that applies build X is guaranteed to exist as build X:
    // while an older pin may predate the updater image altogether.
    const enabled = await enableSidecar({
      fs, runner, manifest, env, envPath, installDir, gaps,
      newSecret: gaps.secret ? hex32() : "",
      tag,
      pollIntervalMs,
    });
    if (!enabled.ok) {
      const logs = `\n  → foxden logs ${updater.container}   says why`;
      // The detail is the box's own bytes (term/untrusted.ts): compose and the
      // registry say why far better than a guess would.
      const said = stripEscapes(enabled.detail);
      const login = enabled.step === "login" ? loginRefusal(manifest, env, enabled.detail, "foxden update") : null;
      const [lineText, message] = login
        ? [login.line, `foxden update: ${login.text}`]
        : ({
            up: ["the updater did not start", `foxden update: could not start the updater container.${said ? ` ${said}` : ""}${logs}`],
            ready: ["the updater started but is not answering", `foxden update: the updater container (${container}) came up but did not answer.${logs}`],
          }[enabled.step as "up" | "ready"] as [string, string]);
      line.fail(lineText);
      await putFilesBack();
      return failJson(parsed.json, message, { extra: { ...doc, changed: enabled.step !== "login", enabled: false }, code: 1, caps });
    }
    secret = enabled.secret;
    line.done("the updater is on");
    if (gaps.secret) {
      // The product reads the secret out of its process env, which it only re-reads on a restart.
      // Said once, here, rather than left as a mystery on a page that still says "not enabled".
      // Connected, Admin's Update and Restart buttons ask the product; alone, its own Updates page does.
      const connected = [env.get("CODEFOX_AUTH_ORIGIN"), env.get("CODEFOX_APEX")].some((v) => (v ?? "").trim() !== "") && (env.get("CODEFOX_AUTH_FEED_SECRET") ?? "").trim() !== "";
      const works = connected ? "its Update and Restart buttons in Admin work" : "its own Updates page works";
      note(`foxden update: \`foxden restart\` when this is done; ${manifest.name} picks up the new secret then, and ${works}.`, undefined, caps);
    }
    if (upToDate) {
      if (parsed.json) emitJson({ ...doc, changed: true, steps: enableSteps });
      else note(`foxden update: ${manifest.name} is up to date (build ${shortTag(tag)}); the updater is on.`, undefined, caps);
      report("applied");
      return 0;
    }
  }
  if (!secret) {
    return failJson(parsed.json, `foxden update: ${updater.secretEnv} is blank in ${envPath} and could not be generated.`, { caps });
  }

  // An explicit build while automatic updates are on would be put straight
  // back to `:latest` by the next check; asking for a hold keeps it until a
  // newer build is published. Arctic's own loop lives in the app.
  const hold = parsed.tag !== undefined && env.get(AUTO_UPDATE_KEY) === "1" && updater.appId !== ARCTIC_APP_ID;

  if (!attached) {
    const req = buildApplyRequest(secret, tag, updater.appId, { hold });
    const applyResult = await deliverViaExec(runner, stackName, req, updater.container);

    if (applyResult.code !== 0) {
      const journal = await status(runner, stackName, secret, updater.container, updater.appId);
      if (journal && inFlight(journal) && journal.tag === tag) {
        // The loop (or a deploy) is already applying this very build: follow it.
        attached = journal;
      } else {
        let message: string;
        if (journal && inFlight(journal)) {
          message = `foxden update: refused; an update is already in progress (${journalWords(journal.state)}${journal.tag ? `, to ${shortTag(stripEscapes(journal.tag))}` : ""}).\n  → foxden update   again once \`foxden status\` shows it finished`;
        } else if (journal && journal.state === "rolled-back" && journal.tag === tag) {
          message = `foxden update: refused; ${tag} already failed and was rolled back on this box${journal.error ? ` (${stripEscapes(journal.error)})` : ""}; the previous version is running.\n  → foxden logs ${updater.container}   says why it failed`;
        } else {
          // The sidecar's stderr is the box's bytes (term/untrusted.ts).
          message = `foxden update: the updater sidecar refused the request.${applyResult.stderr.trim() ? ` ${stripEscapes(applyResult.stderr).trim()}` : ""}\n  → foxden logs ${updater.container}   says why`;
        }
        await putFilesBack();
        return failJson(parsed.json, message, { extra: { ...doc, changed: false, journal }, code: 1, caps });
      }
    }
  }

  if (attached) {
    note(`foxden update: an update to build ${shortTag(tag)} is already running (${journalWords(attached.state)}); following it.`, undefined, caps);
    if (enableSteps.length > 0) {
      note(`foxden update: not done while it runs (${enableSteps.join(", ")}).`, undefined, caps);
      note("  → foxden update   again once this one has finished", undefined, caps);
    }
  } else {
    note(`foxden update: updating ${manifest.name} to build ${shortTag(tag)}.`, undefined, caps);
    if (hold) note(`foxden update: automatic updates are on, so ${shortTag(tag)} is held; the hourly check leaves it until a newer build is published.`, undefined, caps);
  }

  // Live terminal: one M4 ladder (pull → snapshot → apply → health); pipes keep notes.
  const short = shortTag(tag);
  const live = caps.interactive && caps.color !== "none";
  let climb: Ladder | null = live
    ? ladder(caps, PHASES.map((p) => ({ id: p.id, label: p.id === "pull" ? `pull ${short}` : p.label })), {
        ...termDeps,
        allowMotion,
      })
    : null;
  /** The rung currently running, so a failure lands on the right row. */
  let rung = -1;
  // On rollback the ladder ends on ✗ and a spinner takes over; every exit below
  // stops whichever is live.
  let restoring: StatusLine | null = null;
  const stopLive = (): void => {
    climb?.stop();
    restoring?.stop();
  };
  const logsHint = `  → foxden logs ${updater.container}   says what the updater did`;

  const startedAt = now();
  let lastState: UpdaterJournal["state"] | undefined;
  let lastPolls: number | undefined;
  let unreachable = 0;
  let finalJournal: UpdaterJournal | null = null;

  for (let i = 0; i < MAX_POLL_ITERATIONS; i++) {
    const journal = await status(runner, stackName, secret, updater.container, updater.appId);

    if (!journal) {
      unreachable++;
      if (unreachable >= MAX_UNREACHABLE_POLLS) {
        stopLive();
        return failJson(parsed.json, `foxden update: lost contact with the updater sidecar mid-update; check it by hand.\n${logsHint}`, {
          extra: { ...doc, changed: true, journal: null },
          code: 1,
          caps,
        });
      }
      await sleep(pollIntervalMs);
      continue;
    }
    unreachable = 0;
    finalJournal = journal;

    if (journal.state !== lastState) {
      const next = phaseIndex(journal.state);
      const rollingBack = journal.state === "rolling-back" || journal.state === "restoring-db";
      if (climb && rollingBack) {
        // Rollback is never one more rung; a poll may land on `restoring-db` without
        // having seen `rolling-back`.
        climb.fail(PHASES[Math.max(0, rung)]!.id, `${short} failed the health gate, rolling back`);
        climb = null;
        const prev = journal.prevTag ? `${shortTag(journal.prevTag)}, ` : "";
        restoring = statusLine(caps, `restoring ${prev}the previous version`, { ...termDeps, motion: allowMotion });
      }
      if (restoring && journal.state === "restoring-db") {
        // Step 6a: the snapshot goes back before the previous containers.
        restoring.update("restoring the database snapshot");
      } else if (climb && next >= 0) {
        // The sidecar may skip a state between polls: earlier rungs settle first.
        for (let r = Math.max(0, rung); r < next; r++) climb.done(PHASES[r]!.id);
        const phase = PHASES[next]!;
        const keeping = phase.id === "snapshot" && journal.prevTag ? `, keeping ${shortTag(journal.prevTag)}` : "";
        climb.start(phase.id, phase.id === "pull" ? `pull ${short}` : `${phase.label}${keeping}`);
        rung = next;
      } else if (!climb && !restoring && !GAVE_UP_STATES.has(journal.state) && journal.state !== "succeeded") {
        const elapsedSec = Math.round((now() - startedAt) / 1000);
        note(`foxden update: [${elapsedSec}s] ${journalWords(journal.state)}`, undefined, caps);
      }
      lastState = journal.state;
    }
    // Health rung carries the attempt count (`update`, so its clock keeps running).
    if (climb && journal.state === "verifying" && journal.polls !== undefined && journal.polls !== lastPolls) {
      lastPolls = journal.polls;
      climb.update("health", `waiting for health (attempt ${journal.polls})`);
    }

    if (journal.state === "succeeded") {
      if (climb) {
        const elapsedSec = Math.round((now() - startedAt) / 1000);
        for (let r = Math.max(0, rung); r < PHASES.length - 1; r++) climb.done(PHASES[r]!.id);
        climb.done("health", `${short} is running  (${elapsedSec}s)`);
      } else {
        restoring?.stop();
      }
      // Ask the new build what it is: the same sentence the app's own banner will say.
      const after = servedStamp((await probeHealth(fetchImpl, manifest.health.url, HEALTH_TIMEOUT_MS, manifest.health.versionField)).body);
      const nowWords = servedSentence(after);
      if (!parsed.json) note(`foxden update: ${manifest.name} updated to ${nowWords ?? `build ${short}`}.`, undefined, caps);
      if (parsed.json) emitJson({ ...doc, changed: true, journal, ...(after ? { served: stampJson(after) } : {}), ...pending, ...syncDoc });
      report("applied");
      return 0;
    }

    if (GAVE_UP_STATES.has(journal.state)) {
      // Ends on the running rung; a rolled-back run already ended it above.
      if (climb) climb.fail(PHASES[Math.max(0, rung)]!.id, journal.state);
      restoring?.stop();
      // The journal is prose from the box, filtered at the print site.
      const snapshot = journal.snapshotPath ? `\n  database snapshot preserved at ${stripEscapes(journal.snapshotPath)}.` : "";
      // The old build is back (or never left), so the old compose file goes with it. Not after a failed rollback: the
      // box is in a state only the operator can judge, and the files are part of what they will read.
      if (journal.state === "rolled-back" || journal.state === "failed") await putFilesBack();
      return failJson(parsed.json, `foxden update: ${journalWords(journal.state)}${journal.error ? ` (${stripEscapes(journal.error)})` : ""}${snapshot}\n${logsHint}`, {
        extra: { ...doc, changed: journal.changed ?? true, journal, ...pending },
        code: 1,
        caps,
      });
    }

    await sleep(pollIntervalMs);
  }

  stopLive();
  return failJson(parsed.json, `foxden update: timed out waiting for the updater sidecar to reach a terminal state.\n${logsHint}`, {
    extra: { ...doc, changed: true, journal: finalJournal, ...pending },
    code: 1,
    caps,
  });
}

