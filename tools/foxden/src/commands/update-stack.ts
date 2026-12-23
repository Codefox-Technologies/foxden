/**
 * What `foxden update` brings a box besides the new images: this binary's compose files, and the `.env` keys the
 * manifest has gained since the box was installed. Only `foxden install` wrote either before, so a box upgraded by the
 * updater alone ran a new build on the last release's compose file and missed every service and key added since
 * (Fennec's `FENNEC_DB_APP_PASSWORD`, which its compose file refuses to start without, was the first).
 *
 * Two rules keep it safe to run on a box somebody has operated:
 *  - **A file is replaced only when it is a copy foxden shipped** (`stack/shipped.ts`: an older release's, or the
 *    current one's). A copy no release carried was edited on the box or put there by a deploy workflow, and is left
 *    alone and named, as doctor's `stack-files` row does. The env example is the one exception: it is reference text
 *    no release fingerprints, and it is refreshed whenever it differs.
 *  - **An `.env` key is added only where it is unset.** Every value the operator set survives untouched; a key foxden
 *    cannot make for itself (a sign-in secret only a person has) is named, never guessed.
 *
 * One file outside the stack is repaired too: Arctic's calendar-sync curl config, which init wrote pointing at the
 * public address. The Basic-Auth gate answers that 401, so auto-join never ran; only its `url` line is rewritten, to
 * the loopback origin, and the secret beside it is kept.
 *
 * The compose files also stay put when this binary's database image is a different Postgres major than the box's
 * (`init`'s `db-major-staged` guard, read from the two files rather than a running database): the next `up -d` would
 * recreate the database on an image that cannot read its data.
 *
 * Plan and apply are separate so `--dry-run` and the confirm question render from exactly what the apply would do.
 * Nothing here reads the process or runs a command: it is `FsPort` and the manifest. The box's own bytes pass through
 * `classifyCopy` and the parsers and are never printed.
 */
import * as path from "node:path";
import { isBlankValue, parseEnv, readEnvValues } from "../env/parse.ts";
import { seedEnv, type SeedOp } from "../env/seed.ts";
import type { Manifest } from "../manifest/schema.ts";
import type { FsPort } from "../ports/fs.ts";
import { ComposeTopologyError, presentComposeFiles } from "../stack/compose.ts";
import { hasStackFile, stackFile } from "../stack/files.ts";
import { beforeMajorUpgrade, composeServiceImage, DB_SERVICE, imageMajor, stagedDbImage } from "../stack/postgres.ts";
import { classifyCopy, sha256Hex } from "../stack/shipped.ts";
import { pgUpgradeFix } from "./doctor/checks.ts";
import { CALENDAR_SYNC_CONF, calendarSyncUrl, isUnset, seedOpsFor as initSeedOpsFor } from "./init/plan.ts";

/** The mode `init` stages compose files at. */
const STAGED_MODE = 0o640;

interface StackFileAction {
  /** Relative to the install directory. */
  path: string;
  /** `write`: missing, or an older copy foxden shipped. `unchanged`: already this binary's. `kept`: a copy no release carried. */
  action: "write" | "unchanged" | "kept";
}

export interface StackSyncPlan {
  /** Why nothing is synced, or null. The files and keys below are empty then. */
  skipped: string | null;
  files: StackFileAction[];
  /** The `.env` keys that would be added, by name only. */
  addedKeys: string[];
  /** Keys the box needs and foxden cannot make: a person sets them (`foxden settings set`). */
  needValue: string[];
  /** Why the compose files stayed put while the `.env` keys were added, or null. */
  filesHeld: string | null;
  /** Arctic's calendar-sync curl config points at the public address and is rewritten to the loopback one. */
  cronRepair: boolean;
  /** Internal to `apply`: the ops (secrets inside) and what the box held before each write. */
  readonly ops: readonly SeedOp[];
  readonly before: ReadonlyMap<string, string | null>;
  /** Internal to `apply`: the repaired curl config (a secret inside), or null. */
  readonly cronConf: string | null;
}

/** What it would do, in the words the question and `--dry-run` use; empty when there is nothing to do. */
export function describeSync(plan: StackSyncPlan): string[] {
  const lines: string[] = [];
  const written = plan.files.filter((f) => f.action === "write").map((f) => f.path);
  const kept = plan.files.filter((f) => f.action === "kept").map((f) => f.path);
  if (written.length > 0) lines.push(`write this foxden's copy of ${written.join(", ")}`);
  if (plan.addedKeys.length > 0) lines.push(`add ${plan.addedKeys.join(", ")} to .env (what you set stays as it is)`);
  if (kept.length > 0) lines.push(`leave ${kept.join(", ")} alone: no foxden release shipped that copy, so it was edited on the server or deployed from elsewhere`);
  if (plan.filesHeld !== null) lines.push(plan.filesHeld);
  if (plan.cronRepair) lines.push("point the calendar-sync cron at the app's loopback address: the public one is behind the password gate");
  if (plan.needValue.length > 0) lines.push(`needs a value from you: ${plan.needValue.join(", ")} (foxden settings set <KEY> <value>)`);
  return lines;
}

/** Is there anything to write? Said apart from `describeSync`, which also carries warnings. */
export function hasWork(plan: StackSyncPlan): boolean {
  return plan.files.some((f) => f.action === "write") || plan.addedKeys.length > 0 || plan.cronRepair;
}

const skipped = (reason: string): StackSyncPlan => ({
  skipped: reason,
  files: [],
  addedKeys: [],
  needValue: [],
  filesHeld: null,
  cronRepair: false,
  ops: [],
  before: new Map(),
  cronConf: null,
});

/** Every file `init` stages for the product that a newer binary may have changed: its compose files and the sizing
 * overlays this box wears or carries, the files a compose file names beside itself, the env example, and Arctic's
 * proxy config. Only what this binary embeds. */
async function targetFiles(fs: FsPort, manifest: Manifest, installDir: string, present: readonly string[]): Promise<string[]> {
  const wanted = [...manifest.stack.composeFiles];
  for (const overlay of manifest.stack.overlays) {
    if (present.includes(overlay.file) || (await fs.exists(`${installDir}/${overlay.file}`))) wanted.push(overlay.file);
  }
  // The box Postgres overlay, on a box that carries it: a newer overlay must reach it, or the product keeps wiring
  // its services to the server the way an older build did.
  const box = manifest.stack.boxPostgres?.overlay;
  if (box !== undefined && (present.includes(box) || (await fs.exists(`${installDir}/${box}`)))) wanted.push(box);
  wanted.push(...manifest.stack.files, path.basename(manifest.envExample));
  if (manifest.id === "recall") wanted.push("infra/caddy/Caddyfile");
  return [...new Set(wanted)].filter((file) => hasStackFile(manifest.id, file));
}

/** Arctic's calendar-sync curl config with its `url` line moved to the loopback origin, or null when it already points
 * there, is absent, or cannot be read. Only a `url` line init wrote is touched. */
export async function repairedCronConf(fs: FsPort, manifest: Manifest, installDir: string): Promise<string | null> {
  if (manifest.id !== "recall") return null;
  const target = `${installDir}/${CALENDAR_SYNC_CONF}`;
  try {
    if (!(await fs.exists(target))) return null;
    const text = await fs.readFile(target);
    const moved = text.replace(/^url = "[^"]*\/api\/cron\/calendar-sync"$/m, `url = "${calendarSyncUrl(manifest)}"`);
    return moved === text ? null : moved;
  } catch {
    return null;
  }
}

/** The Postgres majors of the box's db image and of this binary's: both known and different is a refusal to stage. */
async function majorsDiffer(fs: FsPort, manifest: Manifest, installDir: string, present: readonly string[]): Promise<{ box: number; staged: number } | null> {
  const staged = stagedDbImage(manifest);
  if (staged === null || staged.major === null) return null;
  for (const file of present) {
    const image = composeServiceImage(await fs.readFile(`${installDir}/${file}`), DB_SERVICE);
    if (image === null) continue;
    const box = imageMajor(image);
    return box !== null && box !== staged.major ? { box, staged: staged.major } : null;
  }
  return null;
}

/** `${KEY}` names a template reads. */
const templateKeys = (template: string): string[] => [...template.matchAll(/\$\{([A-Z][A-Z0-9_]*)\}/g)].map((m) => m[1]!);

/** The `.env` keys the manifest has that the box lacks, made the way `init` makes them, and the ones only a person can. */
function newEnvKeys(manifest: Manifest, envText: string): { ops: SeedOp[]; needValue: string[] } {
  // The updater's own secret is the enable path's to make (`updater/enable.ts`): two makers would disagree on it.
  const leftToUpdate = new Set([manifest.updater?.secretEnv].filter((k): k is string => k !== undefined));
  const lines = parseEnv(envText);
  const current: Record<string, string> = {};
  for (const line of lines) if (line.kind === "kv") current[line.key] = line.value;
  const values = readEnvValues(envText);
  const profiles = (values.get("COMPOSE_PROFILES") ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  const off = (profile: string | undefined): boolean => profile !== undefined && values.has("COMPOSE_PROFILES") && !profiles.includes(profile);

  // The answers the box already holds, by the wizard's names: what `init`'s derivations start from.
  const answers: Record<string, string> = {};
  for (const row of manifest.env) {
    if (row.kind !== "prompted" || row.answerKey === undefined) continue;
    const value = (values.get(row.key) ?? "").trim();
    if (value !== "") answers[row.answerKey] = value;
  }

  const made = initSeedOpsFor({ manifest, answers, secrets: {}, basicAuthHash: "", overlayId: null, current, fresh: false });
  const byKey = new Map(manifest.env.map((row) => [row.key, row] as const));
  const keep = new Map<string, SeedOp>();
  const needValue: string[] = [];
  for (const op of made) {
    const row = byKey.get(op.key);
    if (row === undefined || leftToUpdate.has(op.key) || !isUnset(current[op.key]) || keep.has(op.key)) continue;
    if ((row.kind === "generated" || row.kind === "derived" || row.kind === "prompted") && off(row.profile)) continue;
    if (row.kind === "generated" && row.gen !== "hex32") continue; // a hash only the wizard's password makes
    if (row.kind === "derived" && row.from !== "template") {
      if ((answers[row.from] ?? "") === "") {
        needValue.push(row.key);
        continue;
      }
    }
    keep.set(op.key, op);
  }
  // A template reads other keys: keep it only when each is set already or is being added.
  for (const key of [...keep.keys()]) {
    const row = byKey.get(key);
    if (row?.kind !== "derived" || row.from !== "template") continue;
    const unresolved = templateKeys(row.template ?? "").some((k) => isUnset(current[k]) && !keep.has(k));
    if (unresolved) {
      keep.delete(key);
      needValue.push(key);
    }
  }
  // A required key nothing above could make, and no one has set.
  for (const row of manifest.env) {
    if (row.kind !== "prompted" || row.optional === true || off(row.profile)) continue;
    if (leftToUpdate.has(row.key)) continue;
    if (isBlankValue(current[row.key] ?? "") && !needValue.includes(row.key)) needValue.push(row.key);
  }
  return { ops: [...keep.values()], needValue };
}

export interface PlanInput {
  fs: FsPort;
  manifest: Manifest;
  installDir: string;
  /** The box's `.env`, as read. */
  envText: string;
}

/** Read-only. */
export async function planStackSync(input: PlanInput): Promise<StackSyncPlan> {
  const { fs, manifest, installDir, envText } = input;
  let present: readonly string[];
  try {
    const files = await presentComposeFiles(fs, installDir, manifest);
    if (!files.installed) return skipped(`${manifest.title}'s compose file is not in ${installDir}: not a layout foxden staged`);
    present = files.present;
  } catch (error) {
    if (error instanceof ComposeTopologyError) return skipped("the saved stack names a compose file that is missing");
    throw error;
  }

  const before = new Map<string, string | null>();
  const keys = newEnvKeys(manifest, envText);
  const differ = await majorsDiffer(fs, manifest, installDir, present);
  const files: StackFileAction[] = [];
  let filesHeld: string | null = null;
  if (differ !== null) {
    filesHeld =
      `leave the compose files alone: this server's database runs Postgres ${differ.box} and this foxden's compose file runs ${differ.staged}, ` +
      `which cannot read its data (${pgUpgradeFix(manifest, differ.box, differ.staged)})`;
  } else {
    for (const file of await targetFiles(fs, manifest, installDir, present)) {
      const target = `${installDir}/${file}`;
      const wanted = stackFile(manifest.id, file);
      if (!(await fs.exists(target))) {
        files.push({ path: file, action: "write" });
        before.set(file, null);
        continue;
      }
      const onBox = await fs.readFile(target);
      if (onBox === wanted) {
        files.push({ path: file, action: "unchanged" });
        continue;
      }
      // The env example is reference text `init` reads back for its placeholder check, and no release fingerprints it:
      // it is refreshed whenever it differs, where a compose file no release shipped is the operator's.
      // A copy whose only edit is the one `foxden update --database` made is still a release's.
      const copies = [onBox, ...beforeMajorUpgrade(onBox)].map((text) => classifyCopy(manifest.id, file, sha256Hex(text)).state);
      const copy = file === path.basename(manifest.envExample) || copies.some((state) => state !== "unknown") ? "older" : "unknown";
      if (copy === "unknown") {
        files.push({ path: file, action: "kept" });
        continue;
      }
      files.push({ path: file, action: "write" });
      before.set(file, onBox);
    }
  }
  const cronConf = await repairedCronConf(fs, manifest, installDir);
  return {
    skipped: null,
    files,
    addedKeys: keys.ops.map((op) => op.key),
    needValue: keys.needValue,
    filesHeld,
    cronRepair: cronConf !== null,
    ops: keys.ops,
    before,
    cronConf,
  };
}

/** Writes what `planStackSync` said. The files go first, atomically; then every added key in one write of `.env`. */
export async function applyStackSync(fs: FsPort, installDir: string, plan: StackSyncPlan, manifestId: string): Promise<void> {
  for (const file of plan.files) {
    if (file.action !== "write") continue;
    const target = `${installDir}/${file.path}`;
    const dir = path.posix.dirname(target);
    if (dir !== installDir) await fs.mkdir(dir);
    await fs.writeFileAtomic(target, stackFile(manifestId, file.path), STAGED_MODE);
  }
  if (plan.ops.length > 0) await seedEnv(fs, `${installDir}/.env`, plan.ops);
  // Kept if the update rolls back: the loopback address serves every build.
  if (plan.cronConf !== null) await fs.writeFileAtomic(`${installDir}/${CALENDAR_SYNC_CONF}`, plan.cronConf, 0o600);
}

/** The calendar-sync repair alone, for a box already on the latest build (nothing else to apply): true when written. */
export async function repairCronConf(fs: FsPort, manifest: Manifest, installDir: string): Promise<boolean> {
  const moved = await repairedCronConf(fs, manifest, installDir);
  if (moved === null) return false;
  await fs.writeFileAtomic(`${installDir}/${CALENDAR_SYNC_CONF}`, moved, 0o600);
  return true;
}

/** Puts the compose files back as they were, for an update that did not land. The `.env` keys stay: a key an old build
 * does not read is harmless, and a generated secret should not change on the next try. */
export async function revertStackFiles(fs: FsPort, installDir: string, plan: StackSyncPlan): Promise<void> {
  for (const file of plan.files) {
    if (file.action !== "write") continue;
    const target = `${installDir}/${file.path}`;
    const was = plan.before.get(file.path);
    if (was === undefined) continue;
    if (was === null) await fs.unlink(target);
    else await fs.writeFileAtomic(target, was, STAGED_MODE);
  }
}

/** The plan as a `--json` field: names only. */
export function syncJson(plan: StackSyncPlan): {
  stack: {
    skipped: string | null;
    written: string[];
    unchanged: string[];
    kept: string[];
    keysAdded: string[];
    needValue: string[];
    filesHeld: string | null;
    cronRepaired: boolean;
  };
} {
  const named = (action: StackFileAction["action"]) => plan.files.filter((f) => f.action === action).map((f) => f.path);
  return {
    stack: {
      skipped: plan.skipped,
      written: named("write"),
      unchanged: named("unchanged"),
      kept: named("kept"),
      keysAdded: plan.addedKeys,
      needValue: plan.needValue,
      filesHeld: plan.filesHeld,
      cronRepaired: plan.cronRepair,
    },
  };
}
