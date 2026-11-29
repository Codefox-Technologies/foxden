/**
 * `foxden update --auto on|off|status`: the operator's switch for automatic
 * updates, and the one place that says what the loop is doing.
 *
 * The updater checks hourly for a newer build and applies it the same way
 * `foxden update` does: snapshot first, rolled back if the new build never
 * reports healthy (packages/updater/auto.sh). On a box installed earlier
 *  it is off until an operator says so, because an update restarts the
 * product; a new install is given it on by `foxden init`, which says so in its
 * plan and its hand-over (init/plan.ts `newInstall`). The switch is one `.env` key the
 * updater reads when it starts, so `on` is that key plus whatever it takes for
 * a sidecar to be running and reading it: started if it was not, recreated
 * alone if it was (the product itself is not touched). It is not reported as
 * on until the sidecar's own `/status` says its loop is armed.
 *
 * Arctic is the exception. Its switch is a setting inside the app
 * (Settings → Updates), stored in its database; `ARCTIC_AUTO_UPDATE` in
 * `.env` is only the value the app starts from until a manager chooses
 * (products/arctic/lib/auto-update.ts), so that is what this writes there.
 */
import { seedEnv } from "../env/seed.ts";
import { readEnvValues } from "../env/parse.ts";
import type { Manifest } from "../manifest/schema.ts";
import type { FsPort } from "../ports/fs.ts";
import type { CommandRunner } from "../ports/runner.ts";
import type { Capabilities } from "../term/capabilities.ts";
import { emitJson, failJson, note } from "../term/json.ts";
import { stripEscapes } from "../term/untrusted.ts";
import { AUTO_UPDATE_WORDS } from "@codefox/shared/updates/words.ts";
import { ARCTIC_APP_ID, TAG_PATTERN, journalWords, shortTag, status, updaterBusy, type AutoState, type UpdaterJournal } from "../updater/client.ts";
import {
  anyGap,
  declaresAutoImage,
  describeGaps,
  enableSidecar,
  recreateUpdater,
  waitForSidecar,
  type UpdaterGaps,
} from "../updater/enable.ts";
import { NOT_READY_EXIT_CODE } from "./runner-failure.ts";
import { busyRestartRefusal } from "./update-busy.ts";
import { loginRefusal } from "./update-login.ts";
import type { UpdateOutcome } from "./update-all.ts";

/** The `.env` key packages/updater/config.sh reads. */
export const AUTO_UPDATE_KEY = "UPDATER_AUTO_UPDATE";
/** The `.env` key Arctic's app starts from (products/arctic/lib/auto-update.ts). */
export const ARCTIC_AUTO_UPDATE_KEY = "ARCTIC_AUTO_UPDATE";

export interface AutoInput {
  on: boolean;
  manifest: Manifest;
  updater: NonNullable<Manifest["updater"]>;
  /** `.env` as read (`readEnvValues`: effective values, last duplicate wins). */
  env: ReadonlyMap<string, string>;
  envPath: string;
  installDir: string;
  gaps: UpdaterGaps;
  fs: FsPort;
  runner: CommandRunner;
  caps: Capabilities;
  json: boolean;
  dryRun: boolean;
  host: string | null;
  pollIntervalMs: number;
  /** A fresh secret, called only when one has to be written. */
  newSecret: () => string;
  /** The 40-hex build the app serves, or null: the sidecar is started at it. */
  served: () => Promise<string | null>;
  /** `:latest`'s commit sha, or null when it cannot be read, only for the pin warning. */
  latest: () => Promise<string | null>;
  onOutcome?: (outcome: UpdateOutcome) => void;
}

/** Blank or absent is off: that is how `entrypoint.sh` reads it, so a blank
 * key and `--auto off` are the same setting, not a change. The one reading of
 * the switch in the CLI: `status` shows the same line from it. */
export function settingOf(env: ReadonlyMap<string, string>, key: string): "0" | "1" | string {
  return env.get(key) || "0";
}

/** Why a product that rolls only by hand has no automatic updates: one sentence, shared with `update --all`. */
export function manualOnlyWhy(name: string): string {
  return `${name} is updated only when you run foxden update: an automatic update restarts it and would cut live calls.`;
}

export async function setAutoUpdate(input: AutoInput): Promise<number> {
  if (input.updater.appId === ARCTIC_APP_ID) return seedArctic(input);

  const { on, manifest, updater, env, caps, json } = input;
  const word = on ? "on" : "off";
  const value = on ? "1" : "0";
  const unchanged = settingOf(env, AUTO_UPDATE_KEY) === value;
  // Only the container matters here: a stale image or a missing profile line
  // is `foxden update`'s business, and the key is read either way.
  const running = !input.gaps.container;
  // On with no sidecar running (or no secret, or no profile) is a switch that
  // nothing reads: the case that used to print "on" and never check.
  const startGaps: UpdaterGaps = { ...input.gaps, image: false };
  const needsEnable = on && anyGap(startGaps);
  const base = { product: manifest.id, host: input.host, autoUpdate: on };

  // Cape rolls only when a person runs `foxden update`: an unattended roll would cut live calls. Said as that, not as
  // a stale file (soft-launch test: it told the operator to re-stage, which could never switch it on).
  if (on && manifest.updater?.manualOnly === true) {
    failJson(json, `foxden update: ${manualOnlyWhy(manifest.name)}\n  → foxden update --product ${manifest.id}   when nobody is on a call`, {
      extra: { ...base, changed: false, manualOnly: true },
      caps,
    });
    return NOT_READY_EXIT_CODE;
  }

  if (on && !(await declaresAutoImage(input.fs, input.installDir, manifest))) {
    failJson(
      json,
      `foxden update: the compose file staged for ${manifest.name} names no image for automatic updates to follow, so the updater would start and never check.\n` +
        "  It was staged before automatic updates existed.\n" +
        `  → foxden init --products ${manifest.id}   stage the current files (the data stays)`,
      { extra: { ...base, changed: false }, caps },
    );
    return NOT_READY_EXIT_CODE;
  }

  const steps = [
    ...(unchanged ? [] : [`set ${AUTO_UPDATE_KEY}=${value} in .env`]),
    ...(needsEnable ? describeGaps(startGaps, updater.secretEnv) : []),
    ...(!needsEnable && running && !unchanged ? ["recreate the updater container (the product keeps running)"] : []),
  ];

  if (input.dryRun) {
    if (json) emitJson({ ...base, dryRun: true, changed: steps.length > 0, steps });
    else {
      note(`foxden update --auto ${word} --dry-run: ${manifest.name}`, undefined, caps);
      if (steps.length === 0) note(`  → automatic updates are already ${word}; nothing would change.`, undefined, caps);
      for (const step of steps) note(`  would    ${step}`, undefined, caps);
    }
    input.onOutcome?.(steps.length > 0 ? "planned" : "unchanged");
    return 0;
  }

  if (steps.length === 0) {
    if (json) emitJson({ ...base, changed: false, steps });
    else note(`foxden update: automatic updates are already ${word} for ${manifest.name}.`, undefined, caps);
    input.onOutcome?.("unchanged");
    return 0;
  }

  if (running) {
    // Recreating the updater mid-update would kill the sequence that is
    // rolling the product: the one moment its rollback matters.
    const busy = await updaterBusy(input.runner, manifest, env);
    if (busy) {
      return failJson(
        json,
        busyRestartRefusal(manifest, busy, "so the updater cannot be restarted to take the new setting.", `foxden update --auto ${word}`),
        { extra: { ...base, changed: false, journal: busy }, code: 1, caps },
      );
    }
  }

  if (!unchanged) await seedEnv(input.fs, input.envPath, [{ key: AUTO_UPDATE_KEY, value }]);

  const pinned = (env.get("TAG") ?? "").trim();
  if (on && TAG_PATTERN.test(pinned)) {
    const latest = await input.latest();
    if (latest !== null && latest !== pinned) {
      note(`foxden update: .env pins TAG=${shortTag(pinned)}, and :latest is ${shortTag(latest)}; the first check moves ${manifest.name} to it.`, undefined, caps);
    }
  }

  // Off with no sidecar running: the key is all there is to change.
  if (!running && !needsEnable) {
    if (json) emitJson({ ...base, changed: true, steps, auto: null });
    else note(`foxden update: ${manifest.name} ${AUTO_UPDATE_WORDS.off}. Updates happen only when you run \`foxden update\`.`, undefined, caps);
    input.onOutcome?.("applied");
    return 0;
  }

  // The sidecar comes up as the build the app serves: every build publishes
  // the updater at its own commit, and an older `.env` pin may predate the
  // loop. Unknown falls back to the pin, which compose reads anyway.
  const tag = (await input.served()) ?? (TAG_PATTERN.test(pinned) ? pinned : null);
  let secret = (env.get(updater.secretEnv) ?? "").trim();
  if (needsEnable) {
    const enabled = await enableSidecar({
      fs: input.fs,
      runner: input.runner,
      manifest,
      env,
      envPath: input.envPath,
      installDir: input.installDir,
      gaps: startGaps,
      newSecret: startGaps.secret ? input.newSecret() : "",
      tag,
      pollIntervalMs: input.pollIntervalMs,
      force: running && !unchanged,
    });
    if (!enabled.ok) return enableFailed(input, enabled.step, enabled.detail, value);
    secret = enabled.secret;
  } else {
    const up = await recreateUpdater(input.fs, input.runner, manifest, input.installDir, tag);
    if (up.code !== 0) return enableFailed(input, "up", up.stderr.trim(), value);
  }

  // A state dir outlives its container, so the first answer can still carry
  // the previous run's report; wait for this one's. A sidecar that reports no
  // `auto` at all predates the report and is taken at its first answer.
  const journal = await waitForSidecar(input.runner, manifest.stack.name, secret, updater, input.pollIntervalMs, (j) => j.auto === undefined || j.auto.on === on);
  if (!journal) return enableFailed(input, "ready", "", value);
  const auto = journal.auto;
  if (auto && auto.on !== on) {
    return failJson(
      json,
      `foxden update: ${AUTO_UPDATE_KEY}=${value} is written and the updater restarted, but it reports automatic updates ${auto.on ? "on" : "off"}${auto.reason ? `: ${stripEscapes(auto.reason)}` : ""}.\n` +
        `  → foxden logs ${updater.container}   says why`,
      { extra: { ...base, changed: true, steps, auto }, code: 1, caps },
    );
  }

  if (json) emitJson({ ...base, changed: true, steps, auto: auto ?? null });
  else if (on) {
    note(`foxden update: ${manifest.name} now ${AUTO_UPDATE_WORDS.on}. Each hour the updater looks for a newer build and applies it (snapshot first, rolled back if it does not come up healthy).`, undefined, caps);
    note(`  A build that failed here is not retried; the next one is. \`foxden update --auto\` shows the last check.`, undefined, caps);
    if (!auto) {
      note(`  This updater does not report its checks yet. \`foxden update\` moves it to the newest build, which does.`, undefined, caps);
    }
  } else {
    note(`foxden update: ${manifest.name} ${AUTO_UPDATE_WORDS.off}. Updates happen only when you run \`foxden update\`.`, undefined, caps);
  }
  input.onOutcome?.("applied");
  return 0;
}

function enableFailed(input: AutoInput, step: "login" | "up" | "ready", detail: string, value: string): number {
  const { manifest, updater, caps } = input;
  // A failed sign-in never started the updater, so its logs have nothing to say.
  const why =
    step === "login"
      ? loginRefusal(manifest, input.env, detail, `foxden update --auto ${input.on ? "on" : "off"}`).text
      : step === "up"
        ? `the updater container did not start.${detail ? ` ${stripEscapes(detail)}` : ""}\n  → foxden logs ${updater.container}   says why`
        : `the updater container came up but did not answer.\n  → foxden logs ${updater.container}   says why`;
  return failJson(
    input.json,
    `foxden update: ${AUTO_UPDATE_KEY}=${value} is written, but ${why}`,
    { extra: { product: manifest.id, host: input.host, autoUpdate: input.on, changed: true }, code: 1, caps },
  );
}

/** Arctic: the `.env` seed only. A manager's stored choice wins once made, and
 * the app reads its environment when it starts, so nothing is restarted here:
 * an operator who wants it now says so. */
async function seedArctic(input: AutoInput): Promise<number> {
  const { on, manifest, env, caps, json } = input;
  const value = on ? "1" : "0";
  const unchanged = settingOf(env, ARCTIC_AUTO_UPDATE_KEY) === value;
  const steps = unchanged ? [] : [`set ${ARCTIC_AUTO_UPDATE_KEY}=${value} in .env`];
  const base = { product: manifest.id, host: input.host, autoUpdate: on, seeded: true };

  if (input.dryRun || unchanged) {
    if (json) emitJson({ ...base, ...(input.dryRun ? { dryRun: true } : {}), changed: steps.length > 0, steps });
    else if (unchanged) note(`foxden update: ${ARCTIC_AUTO_UPDATE_KEY} is already ${value} for ${manifest.name}.`, undefined, caps);
    else {
      note(`foxden update --auto ${on ? "on" : "off"} --dry-run: ${manifest.name}`, undefined, caps);
      for (const step of steps) note(`  would    ${step}`, undefined, caps);
    }
    input.onOutcome?.(input.dryRun && !unchanged ? "planned" : "unchanged");
    return 0;
  }

  await seedEnv(input.fs, input.envPath, [{ key: ARCTIC_AUTO_UPDATE_KEY, value }]);
  if (json) emitJson({ ...base, changed: true, steps });
  else {
    note(`foxden update: ${ARCTIC_AUTO_UPDATE_KEY}=${value} is set for ${manifest.name}. It is where the app starts from: once a manager chooses in ${manifest.name}, that choice wins.`, undefined, caps);
    note(`  → foxden restart --product ${manifest.id}   ${manifest.name} reads it when it starts`, undefined, caps);
    if (on && anyGap({ ...input.gaps, image: false })) {
      note("  → foxden update   turn the updater on; the app's hourly check goes through it", undefined, caps);
    }
  }
  input.onOutcome?.("seeded");
  return 0;
}

/** `--auto` with no product named on a server with several, or with `--all`: one line per product, read from each
 * `.env` (launch test: it asked for `--product`, and `--all` refused). `--product` reads one in full. */
export async function autoStatusAll(input: { manifests: readonly Manifest[]; fs: FsPort; caps: Capabilities; json: boolean }): Promise<number> {
  const { manifests, fs, caps, json } = input;
  const rows: Array<{ product: string; name: string; setting: "on" | "off" | null; why?: string }> = [];
  for (const manifest of manifests) {
    const updater = manifest.updater;
    const envPath = `${manifest.installDir}/.env`;
    const env = (await fs.exists(envPath)) ? readEnvValues(await fs.readFile(envPath)) : new Map<string, string>();
    const { id: product, name } = manifest;
    if (!updater) rows.push({ product, name, setting: null, why: "no updater: foxden update does not drive it" });
    else if (updater.manualOnly === true) rows.push({ product, name, setting: "off", why: manualOnlyWhy(name).replace(`${name} is `, "") });
    else if (updater.appId === ARCTIC_APP_ID) {
      const setting = settingOf(env, ARCTIC_AUTO_UPDATE_KEY) === "1" ? "on" : "off";
      rows.push({ product, name, setting, why: `the first setting; a manager's choice in ${name} wins` });
    } else rows.push({ product, name, setting: settingOf(env, AUTO_UPDATE_KEY) === "1" ? "on" : "off" });
  }
  if (json) {
    emitJson({ products: rows.map(({ name: _name, ...row }) => row) });
    return 0;
  }
  const pad = Math.max(...rows.map((r) => r.name.length));
  note("foxden update --auto: automatic updates on this server", undefined, caps);
  for (const r of rows) note(`  ${r.name.padEnd(pad)}  ${(r.setting ?? "-").padEnd(3)}${r.why ? `  ${r.why}` : ""}`, undefined, caps);
  note("  → foxden update --auto status --product <name>   what one product's updater last saw and did", undefined, caps);
  return 0;
}

export interface AutoStatusInput {
  manifest: Manifest;
  updater: NonNullable<Manifest["updater"]>;
  env: ReadonlyMap<string, string>;
  gaps: UpdaterGaps;
  runner: CommandRunner;
  caps: Capabilities;
  json: boolean;
  host: string | null;
}

/** `--auto` alone: the setting, what the loop last saw and decided, and the
 * last update the sidecar ran: read, never changed. */
export async function autoStatus(input: AutoStatusInput): Promise<number> {
  const { manifest, updater, env, caps, json } = input;
  const arctic = updater.appId === ARCTIC_APP_ID;
  const key = arctic ? ARCTIC_AUTO_UPDATE_KEY : AUTO_UPDATE_KEY;
  const setting = settingOf(env, key) === "1" ? "on" : "off";
  const secret = (env.get(updater.secretEnv) ?? "").trim();
  const journal: UpdaterJournal | null =
    !input.gaps.container && secret ? await status(input.runner, manifest.stack.name, secret, updater.container, updater.appId) : null;
  const auto: AutoState | null = journal?.auto ?? null;
  const last = journal && journal.state !== "idle" ? lastRun(journal) : null;

  if (json) {
    emitJson({ product: manifest.id, host: input.host, setting, key, ...(arctic ? { seedOnly: true } : {}), auto, last });
    return 0;
  }
  note(`foxden update --auto: ${manifest.name}`, undefined, caps);
  note(`  setting  ${setting}  (${key} in .env${arctic ? `; a manager's choice in ${manifest.name} wins` : ""})`, undefined, caps);
  if (!journal) {
    note(`  updater  not answering${input.gaps.container ? " (not running)" : ""}`, undefined, caps);
    if (setting === "on") note("  → foxden update   turn the updater on", undefined, caps);
  } else if (!arctic) {
    if (!auto) note("  loop     not reported (this updater predates the report; `foxden update` moves it)", undefined, caps);
    else {
      const seen = [
        auto.checkedAt ? `checked ${stripEscapes(auto.checkedAt)}` : null,
        auto.decision ? stripEscapes(auto.decision) : null,
        auto.reason ? stripEscapes(auto.reason) : null,
      ].filter(Boolean).join(", ");
      note(`  loop     ${auto.on ? "on" : "off"}${seen ? ` (${seen})` : ""}`, undefined, caps);
      if (auto.latest) note(`  latest   ${stripEscapes(auto.latest)}`, undefined, caps);
    }
  }
  if (last) {
    const tag = last.tag ? ` ${shortTag(last.tag)}` : "";
    const when = last.finishedAt ? ` at ${last.finishedAt}` : "";
    note(`  last     ${journalWords(last.state)}${tag}${when}${last.source ? ` (${last.source})` : ""}${last.hold ? ", held" : ""}`, undefined, caps);
  }
  return 0;
}

/** The journal's fields a reader of `--auto` needs, the box's bytes filtered. */
function lastRun(j: UpdaterJournal): Pick<UpdaterJournal, "state" | "tag" | "finishedAt" | "source" | "hold" | "error"> {
  return {
    state: j.state,
    ...(j.tag ? { tag: stripEscapes(j.tag) } : {}),
    ...(j.finishedAt ? { finishedAt: stripEscapes(j.finishedAt) } : {}),
    ...(j.source ? { source: j.source } : {}),
    ...(j.hold ? { hold: true } : {}),
    ...(j.error ? { error: stripEscapes(j.error) } : {}),
  };
}
