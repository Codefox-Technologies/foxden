/**
 * `foxden update`: the newest version of everything, in one go. It looks first, says what is newer, asks once, and then
 * does it: this program, then each app that has a newer build.
 *
 *  - **This program goes first.** The apps' own files and the update itself are inside it, so an old foxden would hand a
 *    server old files. It replaces itself and the new one carries on in the same terminal, with the yes already given.
 *  - **Each app is `update`'s own path**, with its backup, its health check and its way back, one after another. One that
 *    fails is back on the version it had, and does not stop the others.
 *  - **An app with no updater is left alone**, never `pull && up -d`: that is a weaker promise that looks the same.
 *
 * `--auto on|off` for every app is here too: a switch restarts nothing, so it is one question and one answer.
 */
import { displayWord, plainName } from "../catalog.ts";
import { readInstallRecord } from "../install-record.ts";
import { loadManifest, manifestIds } from "../manifest/load.ts";
import type { FsPort } from "../ports/fs.ts";
import type { CommandRunner } from "../ports/runner.ts";
import { compareVersions } from "../release.ts";
import { cancelled, type Ask } from "../term/ask.ts";
import type { Capabilities } from "../term/capabilities.ts";
import { sentenceList } from "../term/format.ts";
import { captureJson, emitJson, failJson, note } from "../term/json.ts";
import { statusLine } from "../term/live.ts";
import { dot, paint, symbol } from "../term/render.ts";
import { VERSION } from "../version.ts";
import { locateAll } from "./resolve-product.ts";
import { latestTag, versionOfTag } from "./self-update.ts";
import { manualOnlyWhy } from "./update-auto.ts";

/** What one app's `update` run did, when it ended at exit 0. `seeded` is `--auto` on Arctic, whose switch lives in the app. */
export type UpdateOutcome = "applied" | "unchanged" | "declined" | "planned" | "seeded";

type AppOutcome =
  | { id: string; name: string; status: "updated" | "unchanged" | "declined" | "planned" | "seeded"; ran?: unknown[] }
  | { id: string; name: string; status: "failed"; code: number; ran?: unknown[] }
  /** Installed, but this build cannot update it safely. */
  | { id: string; name: string; status: "skipped"; why: string };

/** `update`'s single-app entry point, passed in rather than imported: `update.ts` dispatches here, and importing it back
 * would be a cycle. It says what it did through `onOutcome`: an exit 0 is a decline as often as an update. */
type UpdateOne = (args: string[], onOutcome?: (outcome: UpdateOutcome) => void) => Promise<number>;

export interface UpdateAllInput {
  /** `update`'s argv with `--all`, `--no-self` and the apps already removed. */
  passThrough: string[];
  /** The apps named; empty for every one installed. */
  only: readonly string[];
  /** The server's filesystem and runner: where the apps are found. */
  fs: FsPort;
  runner: CommandRunner;
  /** This machine's, where the program lives: the release check. */
  localRunner: CommandRunner;
  caps: Capabilities;
  json: boolean;
  dryRun: boolean;
  /** `--no-self`: the program itself is left as it is. */
  skipSelf: boolean;
  /** `--auto on|off` for every app, or absent for an update. */
  auto?: "on" | "off";
  /** A terminal that can ask. */
  interactive: boolean;
  ask: Ask;
  /** `[user@]host[:port]`, or null for this machine, printed, never dialled. */
  host: string | null;
  updateOne: UpdateOne;
  /** Replaces this program with the newest release; its exit code. */
  updateSelf: () => Promise<number>;
  /** Runs the program just installed in this terminal, with these words. */
  rerun: (words: string[]) => Promise<number>;
}

/** The newer release of this program, null when there is none, and undefined when it could not be asked, which is no
 * reason to leave the apps as they are. */
async function newerRelease(runner: CommandRunner): Promise<string | null | undefined> {
  const lookup = await latestTag(runner).catch(() => null);
  if (!lookup?.ok) return undefined;
  const latest = versionOfTag(lookup.tag);
  return (compareVersions(latest, VERSION) ?? 0) > 0 ? latest : null;
}

export async function updateAll(input: UpdateAllInput): Promise<number> {
  const { caps, json, host } = input;
  const canAsk = input.interactive && !json;
  // Over SSH each probe is a round trip, so the apps are looked for once here and each run is given the folder found.
  const ids = manifestIds().filter((id) => input.only.length === 0 || input.only.includes(id));
  const located = await locateAll(ids, input.fs, await readInstallRecord(input.fs), input.runner);
  const installed = ids.flatMap((id, i) => (located[i] ? [{ id, name: plainName(id), dir: located[i]!, manifest: loadManifest(id) }] : []));
  const missing = input.only.filter((id) => !installed.some((a) => a.id === id));
  if (missing.length > 0) {
    return failJson(json, `foxden update: ${sentenceList(missing.map(plainName))} ${missing.length === 1 ? "is" : "are"} not installed on this server.\n  → foxden install ${missing.map(displayWord).join(" ")}`, { caps, code: 3, extra: { installed: false } });
  }
  if (installed.length === 0 && !json) {
    note("Nothing is installed on this server yet.\n  → foxden install", undefined, caps);
    return 0;
  }
  // Every app's run would refuse for the same reason; it is one command, so it is refused once.
  if (!caps.yes && !canAsk && !input.dryRun) {
    const what = input.auto ? `switches automatic updates ${input.auto} for every app` : "restarts every app that has a newer version";
    return failJson(json, `foxden update: this ${what}, and nothing here can confirm it.\n  → run it again with --yes, or on a terminal that can ask`, { caps, extra: { needsConfirmation: true } });
  }

  const outcomes: AppOutcome[] = [];
  const apps = installed.filter((app) => {
    const { updater } = app.manifest;
    const why = !updater ? "it has no updater" : input.auto === "on" && updater.manualOnly === true ? manualOnlyWhy(app.name).replace(`${app.name} is `, "") : null;
    if (why !== null) outcomes.push({ id: app.id, name: app.name, status: "skipped", why });
    return why === null;
  });
  const one = (app: (typeof apps)[number], extra: string[], onOutcome?: (o: UpdateOutcome) => void): Promise<number> =>
    input.updateOne(["--product", app.id, "--install-dir", app.dir, ...input.passThrough, ...extra], onOutcome);

  // What is newer, before anything is asked. A document's reader gets each app's own answer instead (`ran`).
  let due = apps;
  if (!input.auto) {
    const pulse = statusLine(caps, "looking for newer versions", {});
    let newer: string | null | undefined = null;
    let unread: string[] = [];
    let why = "";
    // Already on the newest build, with something about its updates to put right.
    let repairs: string[] = [];
    try {
      const looking = input.skipSelf ? null : newerRelease(input.localRunner);
      if (!json) {
        const [codes, docs] = await captureJson(() => Promise.all(apps.map((app) => one(app, ["--dry-run", "--json"]))), { hush: true });
        const plans = new Map((docs as Array<{ product: string; changed?: boolean; current?: string | null; target?: string }>).map((d) => [d.product, d]));
        due = apps.filter((app) => plans.get(app.id)?.changed === true);
        repairs = due.filter((app) => plans.get(app.id)!.current === plans.get(app.id)!.target).map((app) => app.name);
        unread = apps.filter((_, i) => codes[i] !== 0).map((app) => app.name);
        why = (docs as Array<{ error?: string }>).find((d) => d.error !== undefined)?.error?.replace(/^foxden update: /, "") ?? "";
      }
      newer = await looking;
    } finally {
      pulse.stop();
    }
    if (!json) {
      if (unread.length > 0) note(`foxden could not find out whether ${sentenceList(unread)} ${unread.length === 1 ? "has" : "have"} a newer version: ${why}`, "warn", caps);
      if (newer === undefined) note(paint(caps, "foxden could not find out whether there is a newer version of itself.", "dim"), undefined, caps);
      const names = [...due.map((a) => a.name).filter((n) => !repairs.includes(n)), ...(newer ? [`foxden itself (${VERSION} to ${newer})`] : [])];
      if (due.length === 0 && names.length === 0) {
        if (unread.length === 0) note(`${paint(caps, symbol(caps, "ok"), "ok")} Everything is up to date.`, undefined, caps);
        return unread.length === 0 ? 0 : 1;
      }
      if (names.length > 0) note(`There is a newer version of ${sentenceList(names)}.`, undefined, caps);
      if (repairs.length > 0) note(`What updates ${sentenceList(repairs)} has to be put right too; ${repairs.length === 1 ? "it keeps" : "they keep"} running meanwhile.`, undefined, caps);
      const same = apps.filter((a) => !due.includes(a) && !unread.includes(a.name)).map((a) => a.name);
      if (same.length > 0) note(paint(caps, `${sentenceList(same)} ${same.length === 1 ? "is" : "are"} up to date.`, "dim"), undefined, caps);
      if (input.dryRun) {
        note(paint(caps, "Nothing was changed: this only looked.", "dim"), undefined, caps);
        return 0;
      }
      if (!caps.yes) {
        if (due.length > repairs.length) note(paint(caps, "Each app is backed up first and is away for about a minute. If one does not come back, it returns to the version it had.", "dim"), undefined, caps);
        const go = await input.ask.confirm({ message: names.length === 0 ? "Do that now?" : names.length === 1 ? "Update it now?" : "Update them now?", initialValue: true });
        if (cancelled(go)) return 130;
        if (!go) {
          note("Nothing was changed.", undefined, caps);
          return 0;
        }
      }
    }
    if (newer && !input.dryRun) {
      // Under --json the one document is the new program's.
      const [code] = json ? await captureJson(input.updateSelf) : [await input.updateSelf()];
      if (code !== 0) {
        note("foxden could not update itself, so your apps were left as they are.\n  → foxden update --no-self   update them with this version", undefined, caps);
        return code;
      }
      // The new program takes over in this terminal: it has the newest files for the apps, and the yes is given.
      return input.rerun(["update", ...input.only.map(displayWord), ...input.passThrough.filter((a) => a !== "--yes" && a !== "-y"), "--yes", "--no-self"]);
    }
  } else if (!caps.yes && !input.dryRun) {
    const go = await input.ask.confirm({
      message: input.auto === "on" ? "Let every app update itself as soon as a new version is out?" : "Stop every app updating itself?",
      initialValue: true,
    });
    if (cancelled(go)) return 130;
    if (!go) {
      note("Nothing was changed.", undefined, caps);
      return 0;
    }
  }

  for (const app of due) {
    let reported: UpdateOutcome | undefined;
    const onOutcome = (outcome: UpdateOutcome) => void (reported = outcome);
    let code: number;
    let ran: unknown[] | undefined;
    // One document out of the whole run: each app's own is nested under `products[].ran`.
    if (json) [code, ran] = await captureJson(() => one(app, [], onOutcome));
    else {
      note(`\n${paint(caps, app.name, "heading")}`, undefined, caps);
      code = await one(app, caps.yes ? [] : ["--yes"], onOutcome);
    }
    const extra = ran ? { ran } : {};
    if (code !== 0) outcomes.push({ id: app.id, name: app.name, status: "failed", code, ...extra });
    else outcomes.push({ id: app.id, name: app.name, status: statusOf(reported), ...extra });
  }

  const failed = outcomes.filter((o) => o.status === "failed");
  if (json) {
    emitJson({ ok: failed.length === 0, dryRun: input.dryRun, host, ...(input.auto ? { auto: input.auto } : {}), counts: countOutcomes(outcomes), products: outcomes.map((o) => ({ ...o, name: loadManifest(o.id).name })) });
    return failed.length === 0 ? 0 : 1;
  }
  // One app has just said how it went.
  if (outcomes.length > 1 || input.auto) {
    note("", undefined, caps);
    for (const outcome of outcomes) note(`  ${summaryLine(caps, outcome, input.auto)}`, undefined, caps);
  }
  return failed.length === 0 ? 0 : 1;
}

/** An exit 0 that said nothing is taken as an update: `update` reports every other ending. */
function statusOf(outcome: UpdateOutcome | undefined): "updated" | "unchanged" | "declined" | "planned" | "seeded" {
  return outcome === undefined || outcome === "applied" ? "updated" : outcome;
}

/** How many apps changed, were already current, or were left alone. */
export function countOutcomes(outcomes: ReadonlyArray<{ status: string }>): { updated: number; current: number; skipped: number } {
  const n = (...statuses: string[]) => outcomes.filter((o) => statuses.includes(o.status)).length;
  return { updated: n("updated", "seeded"), current: n("unchanged"), skipped: n("skipped", "declined", "planned") };
}

function summaryLine(caps: Capabilities, outcome: AppOutcome, auto: "on" | "off" | undefined): string {
  const quiet = paint(caps, dot(caps), "dim");
  switch (outcome.status) {
    case "updated":
      return `${paint(caps, symbol(caps, "ok"), "ok")} ${outcome.name} ${auto === "on" ? "updates itself" : auto === "off" ? "no longer updates itself" : "is updated"}`;
    case "seeded":
      return `${paint(caps, symbol(caps, "ok"), "ok")} ${outcome.name} starts ${auto ?? "on"}; its own setting wins once somebody chooses there`;
    case "unchanged":
      return `${quiet} ${outcome.name} ${auto ? `was already ${auto}` : "is up to date"}`;
    case "declined":
      return `${quiet} ${outcome.name} was left as it is`;
    case "planned":
      return `${quiet} ${outcome.name} would ${auto ? `be switched ${auto}` : "be updated"}`;
    case "skipped":
      return `${paint(caps, symbol(caps, "warn"), "warn")} ${outcome.name} was left as it is: ${outcome.why}`;
    case "failed":
      return `${paint(caps, symbol(caps, "fail"), "error")} ${outcome.name} did not ${auto ? "switch" : "update"}: the reason is above`;
  }
}
