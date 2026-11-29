/**
 * `foxden update --all`: the whole box in one pass: this binary first, then
 * every product installed on the target, in catalog order.
 *
 * Two rules it does not bend, both inherited from `update`:
 *
 *  - **The binary before the products.** The manifests, the compose files and
 *    the update logic all live in this binary (`manifest/load.ts`,
 *    `stack/files.ts`), so a box updated by a stale foxden is a box handed
 *    stale files. A newer release therefore STOPS the run and names the two
 *    commands to type, rather than updating products from the old one. It is a
 *    stop, not a failure: nothing has been touched, so the exit code is 0. The
 *    release is asked about from THIS machine: where the binary and its
 *    sign-in live: never from the box.
 *  - **A product with no updater sidecar is skipped, never downgraded to a
 *    `pull && up -d`.** `update` refuses one by name for the reason in its
 *    header (§4.7); doing it five times in a row does not make it safer. The
 *    summary says which product was skipped and what to run instead.
 *
 * Everything else is `update`'s own path, once per product: including its
 * consent gate, so `--all` without `--yes` asks per product rather than once
 * for the box. One question for one restart is the same rule `update` states.
 * Where nothing can ask, the pass is refused once rather than failing every
 * product in turn. `--all --auto on|off` is the exception: a switch restarts
 * no product, so it is one question for the box and one summary.
 */
import { locateInstall } from "./resolve-product.ts";
import { manualOnlyWhy } from "./update-auto.ts";
import { readInstallRecord } from "../install-record.ts";
import { loadManifest, manifestIds } from "../manifest/load.ts";
import { PUBLIC_AUTH, resolveAuth, latestTag, versionOfTag } from "./self-update.ts";
import { compareVersions } from "../release.ts";
import { VERSION } from "../version.ts";
import { captureJson, emitJson, failJson, note } from "../term/json.ts";
import { dot, paint, symbol } from "../term/render.ts";
import { cancelled, type Ask } from "../term/ask.ts";
import type { Capabilities } from "../term/capabilities.ts";
import type { FsPort } from "../ports/fs.ts";
import type { CommandRunner } from "../ports/runner.ts";

/** What one product's `update` run did, when it ended at exit 0. `seeded` is
 * `--auto` on Arctic, whose switch lives in the app. */
export type UpdateOutcome = "applied" | "unchanged" | "declined" | "planned" | "seeded";

/** What happened to one product in a `--all` pass. */
export type ProductOutcome =
  | { id: string; name: string; status: "updated" | "unchanged" | "declined" | "planned" | "seeded"; ran?: unknown[] }
  | { id: string; name: string; status: "failed"; code: number; ran?: unknown[] }
  /** Installed, but this build cannot update it safely. */
  | { id: string; name: string; status: "skipped"; why: string };

export interface UpdateAllReport {
  /** Products with an `<installDir>/.env` on the target, in catalog order. */
  products: ProductOutcome[];
  /** The newer release that stopped the run before any product was touched. */
  stoppedBy?: { current: string; latest: string };
}

/** `update`'s single-product entry point, passed in rather than imported:
 * `update.ts` dispatches here, and importing it back would be a cycle. It
 * says what it did through `onOutcome`: an exit 0 is a decline as often as
 * an update. */
export type UpdateOne = (args: string[], onOutcome: (outcome: UpdateOutcome) => void) => Promise<number>;

export interface UpdateAllInput {
  /** `update`'s argv with `--all` and `--product` already removed. */
  passThrough: string[];
  /** The box's filesystem and runner: where the products are found. */
  fs: FsPort;
  runner: CommandRunner;
  /** This machine's, where the binary and its sign-in live: the release check. */
  localFs: FsPort;
  localRunner: CommandRunner;
  caps: Capabilities;
  env: Record<string, string | undefined>;
  json: boolean;
  dryRun: boolean;
  /** `--no-self`: the binary check is skipped and the products run anyway. */
  skipSelf: boolean;
  /** `--auto on|off` for every product, or absent for an update. */
  auto?: "on" | "off";
  /** A terminal that can ask; the one question `--auto` puts. */
  interactive: boolean;
  ask?: Ask;
  /** `[user@]host[:port]`, or null for this machine, printed, never dialled. */
  host: string | null;
  updateOne: UpdateOne;
}

/**
 * Is this binary the newest release? `{ newer }` only when the console named a
 * tag higher than `VERSION`. Every other answer: no release,
 * network, an unreadable version: is `null`: a check that cannot be made is
 * not a reason to refuse to update a box, and `self-update` is where the
 * operator hears about a broken release channel. Best-effort by design.
 */
async function newerRelease(
  fs: FsPort,
  runner: CommandRunner,
  env: Record<string, string | undefined>,
  caps: Capabilities,
): Promise<{ latest: string } | null> {
  const auth = (await resolveAuth(fs, env, caps)) ?? PUBLIC_AUTH;
  const lookup = await latestTag(runner, auth);
  if (!lookup.ok) return null;
  const latest = versionOfTag(lookup.tag);
  const order = compareVersions(latest, VERSION);
  return order !== null && order > 0 ? { latest } : null;
}

export async function updateAll(input: UpdateAllInput): Promise<number> {
  const { caps, json, host } = input;
  const where = host ?? "this box";
  const canAsk = input.interactive && !json;

  // Every product's run would refuse for the same reason and the pass would
  // read as N failures; it is one wrong invocation.
  if (!caps.yes && !canAsk && !input.dryRun) {
    const what = input.auto ? `switches automatic updates ${input.auto} for every product` : "restarts every product it updates";
    return failJson(json, `foxden update --all: this ${what} on ${where}, and nothing here can confirm it.\n  → re-run with --yes to confirm, or run it on a terminal that can ask`, {
      caps,
    });
  }

  // A switch installs nothing from this binary, so its age does not matter.
  if (!input.skipSelf && !input.auto) {
    const newer = await newerRelease(input.localFs, input.localRunner, input.env, caps);
    if (newer) {
      const report: UpdateAllReport = { products: [], stoppedBy: { current: VERSION, latest: newer.latest } };
      if (json) {
        emitJson({ ok: true, stopped: "self-update-first", dryRun: input.dryRun, host, ...report });
      } else {
        note(
          `foxden update --all: the foxden command is out of date: ${VERSION}, newest is ${newer.latest}. The manifests and compose files that would be installed come from this binary, so nothing was touched.`,
          undefined,
          caps,
        );
        note("  → foxden self-update        take the newer command", undefined, caps);
        note("  → foxden update --all       then update the products", undefined, caps);
        note("  → foxden update --all --no-self   update the products from this binary anyway", undefined, caps);
      }
      return 0;
    }
  }

  // Installed = an `<installDir>/.env` on the target, the same question every
  // operate command asks. Over SSH each probe is a round trip, so they are
  // asked once here and the per-product runs are given the directory found.
  // The record is read once for the whole sweep and the probes go out together:
  // serially, and without it, this was ~20 round-trips to answer six questions.
  const record = await readInstallRecord(input.fs);
  const located = await Promise.all(manifestIds().map((id) => locateInstall(id, input.fs, record)));
  const installed = manifestIds().flatMap((id, i) => {
    const dir = located[i];
    return dir === undefined || dir === null ? [] : [{ id, name: loadManifest(id).name, dir }];
  });

  if (installed.length === 0) {
    const message = `foxden update --all: no product is installed on ${where}.\n  → foxden init   install one first`;
    if (json) emitJson({ ok: true, dryRun: input.dryRun, host, products: [] });
    else note(message, undefined, caps);
    return 0;
  }

  if (input.auto && !caps.yes && !input.dryRun) {
    const names = installed.map((p) => p.name).join(", ");
    const go = await input.ask!.confirm({
      message: `Turn automatic updates ${input.auto} on ${where} for ${names}? (only the updater restarts; Arctic's is a starting value its managers can change)`,
      initialValue: true,
    });
    if (cancelled(go) || go !== true) {
      note("foxden update --all: nothing changed.", undefined, caps);
      return 0;
    }
  }

  const outcomes: ProductOutcome[] = [];
  for (const { id, name, dir } of installed) {
    const manifest = loadManifest(id);
    if (!manifest.updater) {
      // The same refusal `update` gives one product, said once per product and
      // without ending the pass: the other products on the box are still
      // updatable, and a run that stopped at the first one would leave a box
      // half on the new build.
      outcomes.push({ id, name, status: "skipped", why: "ships no updater sidecar; update it with its own deploy workflow" });
      continue;
    }
    if (input.auto === "on" && manifest.updater.manualOnly === true) {
      // Not a failure of the pass: Cape is kept to hand updates on purpose (`update-auto.ts`).
      outcomes.push({ id, name, status: "skipped", why: manualOnlyWhy(name).replace(`${name} is `, "") });
      continue;
    }
    const perProduct = ["--product", id, "--install-dir", dir, ...input.passThrough];
    let reported: UpdateOutcome | undefined;
    const onOutcome = (outcome: UpdateOutcome) => void (reported = outcome);
    let code: number;
    let ran: unknown[] | undefined;
    if (json) {
      // One document out of `--all`, not one per product: each run's own
      // `--json` output is captured and nested under `products[].ran`
      // (term/json.ts's `captureJson`), so a caller parses one thing.
      [code, ran] = await captureJson(() => input.updateOne(perProduct, onOutcome));
    } else {
      note(paint(caps, `── ${name}`, "dim"), undefined, caps);
      code = await input.updateOne(perProduct, onOutcome);
    }
    const extra = ran ? { ran } : {};
    if (code !== 0) outcomes.push({ id, name, status: "failed", code, ...extra });
    else outcomes.push({ id, name, status: statusOf(reported), ...extra });
  }

  const failed = outcomes.filter((o) => o.status === "failed");
  if (json) {
    emitJson({ ok: failed.length === 0, dryRun: input.dryRun, host, ...(input.auto ? { auto: input.auto } : {}), counts: countOutcomes(outcomes), products: outcomes });
    return failed.length === 0 ? 0 : 1;
  }

  note("", undefined, caps);
  note(`foxden update --all${input.auto ? ` --auto ${input.auto}` : ""} on ${where}:`, undefined, caps);
  for (const outcome of outcomes) note(`  ${summaryLine(caps, outcome, input.auto)}`, undefined, caps);
  if (!input.auto) note(`  ${countsLine(countOutcomes(outcomes))}`, undefined, caps);
  if (failed.length > 0) {
    const verb = input.auto ? "did not switch" : "did not update";
    return failJson(false, `foxden update --all: ${failed.length} of ${outcomes.length} ${verb}.`, { code: 1, caps });
  }
  return 0;
}

/** An exit 0 that said nothing is taken as an update: `update` reports every
 * other ending, so silence is the one path that applied. */
function statusOf(outcome: UpdateOutcome | undefined): "updated" | "unchanged" | "declined" | "planned" | "seeded" {
  return outcome === undefined || outcome === "applied" ? "updated" : outcome;
}

/** How many products changed, were already current, or were left alone. */
export function countOutcomes(outcomes: ReadonlyArray<{ status: string }>): { updated: number; current: number; skipped: number } {
  const n = (...statuses: string[]) => outcomes.filter((o) => statuses.includes(o.status)).length;
  return { updated: n("updated", "seeded"), current: n("unchanged"), skipped: n("skipped", "declined", "planned") };
}

function countsLine(c: { updated: number; current: number; skipped: number }): string {
  const parts = [`${c.updated} updated`, `${c.current} up to date`];
  if (c.skipped > 0) parts.push(`${c.skipped} skipped`);
  return parts.join(", ");
}

function summaryLine(caps: Capabilities, outcome: ProductOutcome, auto: "on" | "off" | undefined): string {
  const quiet = paint(caps, dot(caps), "dim");
  switch (outcome.status) {
    case "updated":
      return `${paint(caps, symbol(caps, "ok"), "ok")} ${outcome.name}${auto ? `: updates itself ${auto}` : ": Updated"}`;
    case "seeded":
      return `${paint(caps, symbol(caps, "ok"), "ok")} ${outcome.name}: starts ${auto ?? "on"}; once a manager chooses in the product, that choice wins`;
    case "unchanged":
      return `${quiet} ${outcome.name}: ${auto ? `already ${auto}` : "Up to date"}`;
    case "declined":
      return `${quiet} ${outcome.name}: Skipped: not applied`;
    case "planned":
      return `${quiet} ${outcome.name}: would ${auto ? `switch ${auto}` : "update"} (see above)`;
    case "skipped":
      return `${paint(caps, symbol(caps, "warn"), "warn")} ${outcome.name}: Skipped: ${outcome.why}`;
    case "failed":
      return `${paint(caps, symbol(caps, "fail"), "error")} ${outcome.name}: see the output above (exit ${outcome.code})`;
  }
}
