/**
 * `foxden install`'s plan: install.sh's mutation sequence, once. Each step mirrors
 * a numbered step of `products/arctic/scripts/install.sh` (research §1) with
 * its line range and owns BOTH preview and execution. `mutating` =
 * "changes the box on THIS run" (§4.3); every side effect crosses the injected
 * `ExecContext` (arch notes §2): no Docker/VPS in CI. `T9(a|b|c)` = the Phase
 * 1 gap fixes: sizing overlay, backup+passphrase, cron secret.
 */

import { combinedCapacity } from "./capacity.ts";
import type { BoxResources } from "../../sizing/engine.ts";
import { INGRESS_KEY, assertSharedInstallation, sharedManifest } from "../../stack/ingress-topology.ts";
import { SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import { orgIdForDomain } from "@codefox/shared/tenancy/domains.ts";
import { adminPairable, displayWord, plainName } from "../../catalog.ts";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import * as path from "node:path";
import { pullPair, registryKeys, resolveLatestSha } from "../../adapters/ghcr.ts";
import { composeDollarEscape } from "../../env/escape.ts";
import { composeBaseArgv, composeEnv, OPERATOR_OVERRIDE } from "../../stack/compose.ts";
import { activeTrustServices, CADDY_ROOT_PATH, INTERNAL_ROOT_PATH, mergeTrustOverride, TRUST_MARKER, trustServices } from "../../stack/internal-trust.ts";
import { hasStackFile, stackFile } from "../../stack/files.ts";
import { BOX_CONTAINER, BOX_DIR, BOX_SCRIPT, BOX_SRC_DIR, boxServerFiles } from "../../stack/box-postgres.ts";
import { BOX_UPDATER_CONTAINER, BOX_UPDATER_DIR, applyBoxUpdater, boxUpdaterUpArgv, planBoxUpdater, planRecreates, planWrites, type BoxFs } from "../../stack/box-updater.ts";
import { boxBusy, waitForUpdater } from "../../updater/enable.ts";
import { PG_UPGRADE_SCRIPT } from "../../stack/postgres.ts";
import { CADDY_IMAGE } from "../../stack/images.ts";
import { stripEscapes } from "../../term/untrusted.ts";
import { waitHealthy } from "../../adapters/health.ts";
import { effectiveValue, isBlankValue, parseEnv, readEnvValues, serializeEnv, type EnvLine, type KvLine } from "../../env/parse.ts";
import { applySeedOps, commentOutBlankOptional, type SeedOp } from "../../env/seed.ts";
import { optionalEnvKeys, publicOriginKey, seededOnce } from "../../manifest/keys.ts";
import { localOrigin, type Manifest } from "../../manifest/schema.ts";
import type { CommandRunner, RunOptions, RunResult } from "../../ports/runner.ts";
import { BOX_KEY_PATH, deriveLinkSecret, ensureBoxKey, inAnyLink, LINKS, planLinks, type LinkProduct } from "../../links.ts";
import { pullProgressParser } from "./pull-progress.ts";
import { gatherCronSchedules } from "../backup.ts";
import { foxdensOwn } from "../config.ts";
import { emailOps } from "../email.ts";
import { companyDomain, type Answers } from "./steps.ts";
import { AUTO_UPDATE_KEY } from "../update-auto.ts";
import { ARCTIC_APP_ID, TAG_PATTERN } from "../../updater/client.ts";
import { aiFor, peopleFor } from "./suite-answers.ts";
import { BUILD_TAG } from "../../version.ts";

import { arcticGate, checkedIngressHost, ingressCaddyfile, ON_DEMAND_KEY, savedRedirects, type IngressSite, type TlsMode } from "./ingress.ts";
export { ingressCaddyfile, type IngressSite, type IngressRoute } from "./ingress.ts";

/** Source label: THIS binary (`src/stack/files.ts`), never the network:
 * `curl`ing made a signed binary root-run unsigned shell, and failed on a
 * private repo. Tagged so a dev build cannot claim a version, nor a signature: only a release is signed. The tag is
 * the one stamped into this binary (`BUILD_TAG`), never the shell's: read from the environment, every release said
 * "a local dev build". */
export function stackSourceLabel(tag: string | undefined = BUILD_TAG): string {
  return tag !== undefined && /^foxden-v(.+)$/.test(tag)
    ? `this signed foxden binary (${tag}); nothing is downloaded`
    : "this foxden binary (a local build, not a signed release); nothing is downloaded";
}

const ENV_MODE = 0o600;
const HEALTH_ATTEMPTS = 40;
const HEALTH_INTERVAL_MS = 5000;
/** Per probe: with no timer, a socket that accepted and never answered stalled the gate. */
const HEALTH_FETCH_TIMEOUT_MS = 5000;
/** Consecutive OKs that end the poll: one let a boot crash-loop hand over a
 * dead stack (13-hostile-sre F8), three cost 10s/product (16-LOW 14). */
const HEALTH_CONSECUTIVE_OK = 2;

// Types

/** A wait with an honest unit, drawn as the ladder's bar under the step. */
export interface StepProgress {
  label: string;
  done: number;
  total: number;
  unit?: "bytes" | "count";
}

/** `RunOptions` named for `onOutput`: chunks as they land, or one whole run
 * from a non-streaming runner: so parsers are written for chunks. */
export type MutateOptions = RunOptions;

export interface ExecContext {
  /** A read-only query. Never recorded in the parity transcript. */
  probe(argv: string[], opts?: RunOptions): Promise<RunResult>;
  /** An action against the box. Recorded in the parity transcript. */
  mutate(argv: string[], opts?: MutateOptions): Promise<RunResult>;
  read(path: string): Promise<string | null>;
  exists(path: string): Promise<boolean>;
  write(path: string, content: string, mode?: number): Promise<void>;
  mkdir(path: string): Promise<void>;
  fetchImpl: typeof fetch;
  sleep(ms: number): Promise<void>;
  /** Sub-progress; absent on every non-live path, so never depend on it. */
  progress?(p: StepProgress): void;
  /** Values one step produces and a later one consumes. */
  shared: {
    basicAuthHash?: string;
    ingressChanged?: boolean;
    /** The ask key a run made for the product that takes unknown hosts, to hand it once Caddy carries it. */
    onDemandKey?: { productId: string; keyEnv: string; key: string };
  };
}

export interface StepOutcome {
  changed: boolean;
  note?: string;
}

export interface PlanStep {
  id: string;
  title: string;
  /** Will this step change the box on this run, given the facts? */
  mutating: boolean;
  /** Review-screen lines (§7 step 8): exactly what this step will do. */
  preview: string[];
  execute(ctx: ExecContext): Promise<StepOutcome>;
}

/** The facts `buildPlan` branches on: doctor's `Facts` plus three init-only reads. */
export interface InitFacts {
  dockerPresent: boolean;
  daemonJsonExists: boolean;
  journaldCapPresent: boolean;
  /** Which of `CRON_MARKERS` already run somewhere on the box: read through
   * `gatherCronSchedules`, the same reader `installCron` guards on, so the
   * review screen's `mutating` marks cannot disagree with what `execute`
   * finds (audit OPEN §3.2: a bare `crontab -l` missed `/etc/cron.d`). */
  cronMarkersPresent: string[];
  envExists: boolean;
  envValues: Record<string, string>;
  /** Best-fitting sizing tier id (`assessProduct`, sizing/engine.ts). */
  tier: string;
  passphraseFileExists: boolean;
}

export interface PlanOptions {
  installDir: string;
  /** `--reset-firewall`: wipe every existing ufw rule first. Off by default. */
  resetFirewall?: boolean;
  /** The port this session reached the box on; a reset must re-allow it. */
  sshPort?: number | null;
  /** Regenerate `.env` from the example even when one exists (install.sh --force). */
  force: boolean;
  /** sshd's variables for `resolveSshPorts`; always passed, so tests do not
   * depend on the developer's login. */
  env: SshEnv;
  /** What `.env` pins `TAG` to, resolved BEFORE the plan so the review names
   * the commit. Absent = the registry was not asked: `TAG=latest`. */
  tag?: InstallTag;
  /** Operator files read on THIS machine that belong on the box, keyed by their
   * box path (`resolveBoxPathAnswers`, box-path.ts). Today only the backup
   * passphrase: over `--host` a path answer naming a local file is copied
   * rather than being written into the box's `.env` verbatim. */
  importedFiles?: Record<string, { content: string; from: string }>;
  /** This product's half of the Admin pairing (`pairingFor`): key → value. */
  pairing?: Record<string, string>;
  /** The domain the company is filed under in every app; `companyDomain` of the answers when absent. */
  company?: string;
  /** The suite-wide answers for this product (suite-answers.ts): the keys to write where nothing is set, and the
   * reasons anything was left out. Absent for a single product: `buildPlan` derives its AI answer itself. */
  suite?: { keys: Record<string, string>; notes: string[] };
  /** Every product this run installs (install dir and public origin), so the env step can wire the product links
   * between them from the box key (`links.ts`). Absent for a single product: a link needs both ends. */
  linkPeers?: Record<string, { installDir: string; origin: string }>;
  /** Products already on this box that this run does not install. `CODEFOX_SUITE` names them; their origin is read
   * from their own `.env` (`installedSiblings`), because this run's domain is no proof of their address. */
  installedPeers?: readonly string[];
  /** Those products' manifests, so the env step reads each one's own address from its `.env` (never this run's
   * domain) and tells this product where it is. */
  installedSiblings?: readonly Manifest[];
  /** Where the box key lives; the box's `BOX_KEY_PATH` unless a harness stages elsewhere. */
  boxKeyPath?: string;
  /** The `<X>_REGISTRY` mirror this run was given (`givenRegistry`): written into `.env` where it holds none, so the
   * product pulls from where preflight checked and the TAG was resolved. */
  registry?: string;
}

/** The product's `<X>_REGISTRY` from init's environment (the shell over `--env-file`), or undefined. */
export function givenRegistry(manifest: Pick<Manifest, "images">, env: Record<string, string | undefined>): string | undefined {
  return env[manifest.images.registryEnv]?.trim() || undefined;
}

/** The version pin `init` seeds. Audit 16 blocker 2: with no `TAG`, every
 * `repo:${TAG:-latest}` made `restart` a silent production upgrade. A 40-hex
 * commit tag, never a digest; `foxden update` moves it. */
export interface InstallTag {
  /** A 40-hex commit tag, or `latest` when nothing could be resolved. */
  tag: string;
  pinned: boolean;
  /** Why the box is unpinned: the operator's one warn line, or null. */
  why: string | null;
  /** Set when the pin is NOT the commit `:latest` points at: the newest commit
   * tag was pinned because nothing shared `:latest`'s digest. Still pinned:
   * this is the line saying what was pinned and why, not a failure. */
  notice?: string;
  /** The registry refused: private with no credentials, or the credentials given. The pull cannot work. */
  refused?: boolean;
}

/** No registry resolution was asked for. Distinct from `--offline`, a choice. */
const TAG_UNRESOLVED: InstallTag = { tag: "latest", pinned: false, why: "the registry was not asked" };

/** Resolve `TAG` through `foxden update`'s adapter with the wizard's answers
 * (no `.env` yet); unpinned is not an error and says so twice. A fetch is not
 * an argv, so the parity transcript is untouched. */
export async function resolveInstallTag(input: {
  manifest: Manifest;
  answers: Answers;
  fetchImpl: typeof fetch;
  offline: boolean;
  /** The `<X>_REGISTRY` mirror this run pulls from, so the pin is resolved where the images are. */
  registry?: string;
}): Promise<InstallTag> {
  const { manifest, answers } = input;
  if (input.offline) return { tag: "latest", pinned: false, why: "--offline: the registry was not asked" };
  const keys = registryKeys(manifest);
  const result = await resolveLatestSha(
    manifest.images,
    answers.registryUsername ?? "",
    answers.registryToken ?? "",
    input.fetchImpl,
    {
      usernameKey: keys.userKey,
      tokenKey: keys.tokenKey,
      command: "foxden install",
      ...(input.registry ? { registry: input.registry } : {}),
      // An install that writes TAG=latest is the one state `foxden update`
      // cannot roll back from, and a rebuilt :latest with no matching commit
      // tag is not rare (the Zed Meet install hit exactly that). A real commit
      // tag, announced, beats an unpinned box; `latest` stays the answer only
      // when the repo carries no commit tag at all, or was not reachable.
      pinNewestWhenNoDigestMatch: true,
    },
  );
  if (result.ok) {
    return result.matchedLatest === false && result.why
      ? { tag: result.sha, pinned: true, why: null, notice: result.why }
      : { tag: result.sha, pinned: true, why: null };
  }
  return { tag: "latest", pinned: false, why: result.error, ...(result.refused ? { refused: true } : {}) };
}

/** Init's refusal when the registry will not serve the images: said before the box is touched, because the pull
 * comes after Docker, the firewall and `.env` are already in place. Null when the pull can go ahead. */
export function registryRefusal(manifest: Manifest, answers: Answers, tag: InstallTag): string | null {
  if (!tag.refused) return null;
  const where = `${manifest.images.default}/${manifest.images.repos[0] ?? ""}`;
  const given = Boolean(answers.registryUsername && answers.registryToken);
  return (
    (given
      ? `foxden install: ${where} refused the registry credentials given for ${manifest.title}, so its images cannot be pulled.\n`
      : `foxden install: ${manifest.title}'s images (${where}) are private, and no registry credentials were given, so they cannot be pulled.\n`) +
    "This run stopped before changing anything on the server.\n" +
    (given
      ? "  → check the registry username, and that the token Codefox issued you has read:packages"
      : "  → pass --registry-username <name> and --registry-token-file <file> (the pull token Codefox issued you),\n" +
        "    or FOXDEN_REGISTRY_USERNAME and FOXDEN_REGISTRY_TOKEN in the --env-file")
  );
}

/** The one warn line an unpinned install prints (the env step's note). */
function unpinnedWarning(manifest: Manifest, why: string): string {
  return (
    `warning: ${manifest.title} is unpinned (TAG=latest): ${why.replace(/\.$/, "")}; ` +
    "foxden restart will run whatever :latest is until foxden update pins a commit"
  );
}

export interface Plan {
  steps: PlanStep[];
  /** Compose files, in `-f` order: base plus any sizing overlay (T9a). */
  composeFiles: string[];
  /** The overlay that sizing selected, or null. */
  overlayId: string | null;
  /** The hex32 secrets this install holds, so the review and the hand-over's escrow list name them unprinted. */
  generatedKeys: string[];
  /** Of those, the ones this run actually writes: all of them on a fresh .env, only the missing ones on a rerun. */
  newSecretKeys: string[];
}

// Sizing → overlay (T9a)

/** The overlay for this box's tier: the small box (one bot) and the large one (eight), neither of which install.sh handles. */
function overlayForTier(manifest: Manifest, tier: string): { id: string; file: string } | null {
  const overlay = manifest.stack.overlays.find((o) => o.appliesWhen.tier === tier);
  return overlay ? { id: overlay.id, file: overlay.file } : null;
}

// .env seeding: the manifest's env rows drive every value

export function hex32(): string {
  return randomBytes(32).toString("hex");
}

export interface SeedInput {
  manifest: Manifest;
  answers: Answers;
  /** `PlanOptions.company`. */
  company?: string;
  /** key → value for every `gen: hex32` row, generated once per run. */
  secrets: Record<string, string>;
  basicAuthHash: string;
  overlayId: string | null;
  /** What the file already carries: the example's when fresh, else the operator's. */
  current: Record<string, string>;
  /** The SHIPPED example's values: a byte-identical `current` on a re-run is a
   * surviving placeholder, so it counts as unset. Absent disables detection. */
  exampleValues?: Record<string, string>;
  /** The file is CREATED this run (fresh / --force): every generated and fixed
   * row seeds. False is the re-run rule. */
  fresh?: boolean;
  /** The tag to pin, written only when the manifest has a `TAG` row and the
   * file has none: only `foxden update` moves an existing one. */
  tag?: string;
  /** `pairingFor`'s keys for this product. Generated rows arrive through
   * `secrets`; the rest are written only where the operator set nothing. */
  pairing?: Record<string, string>;
  /** `PlanOptions.suite`'s keys: written only where the operator set nothing, never over a value. */
  settings?: Record<string, string>;
  /** The plan's compose files as `COMPOSE_FILE`, so `deploy/restore.sh` and a
   * bare `docker compose` run the same stack. Re-seeded every run. */
  composeFile?: string;
  /** The box Postgres server's host name, for a product this run puts on it (`BOX_POSTGRES`), written where the operator
   * set nothing. Absent for a product that keeps its own `db`: it is never seeded by a re-run or an update. */
  boxPostgres?: string;
  /** This run makes the box's first `.env` for the product: none was there when it was planned, not even one `--force` replaces. A
   * new install starts with automatic updates on (product owner); a box that exists keeps its choice,
   * so this is never the updater's fallback (packages/updater/config.sh stays 0) and never a re-run's write. */
  newInstall?: boolean;
}

/** "Has this key actually been set?": NOT `SeedOp.ifBlank`: the example writes
 * unset keys as spaces plus a comment, which `ifBlank` reads as already set (a
 * comment for a secret, no `CRON_SECRET` backfill). Strip the comment. */
/** Arctic's calendar-sync curl config, beside its `.env`: it holds CRON_SECRET, so it is 0600 and out of the cron line. */
export const CALENDAR_SYNC_CONF = ".foxden-calendar-sync.conf";

/** Where the calendar-sync tick goes: `localOrigin` (compose publishes the app on 127.0.0.1 in both layouts), never the
 * public address, which the Basic-Auth gate answers 401 for anything without a password. */
export function calendarSyncUrl(manifest: Manifest): string {
  return `${localOrigin(manifest)}/api/cron/calendar-sync`;
}

export function isUnset(value: string | undefined): boolean {
  if (value === undefined) return true;
  return value.replace(/#.*$/, "").trim() === "";
}

/** `KEY → value` for a parsed `.env`. RAW on purpose: these values become the
 * bytes a seed op compares against and writes back, so reading them the way
 * Compose does (quotes and comments stripped) would rewrite lines nobody
 * touched. A reader that only wants the value takes `readEnvValues`. */
function kvValues(lines: readonly EnvLine[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of lines) if (line.kind === "kv") out[line.key] = line.value;
  return out;
}

/** A new install's `.env`, from the shipped example with its values filled in: the keys that have one, those that are a
 * choice first. What every setting is for stays in the example, which lies beside it. A blank key is left out, so the
 * app sees it unset; a `fixed` one says something by being blank. */
function newEnv(manifest: Manifest, installDir: string, lines: readonly EnvLine[]): string {
  const fixed = new Set(manifest.env.flatMap((row) => (row.kind === "fixed" ? [row.key] : [])));
  const kept = lines.filter((line): line is KvLine => line.kind === "kv" && (!isBlankValue(line.value) || fixed.has(line.key)));
  const own = kept.filter((line) => foxdensOwn(manifest, line.key));
  return [
    `# The settings of ${plainName(manifest.id)} on this server. They hold its keys and passwords: keep this file to yourself.`,
    `# To change one:  foxden settings set KEY value ${displayWord(manifest.id)}`,
    `# Every setting there is, and what it is for:  ${installDir}/${path.basename(manifest.envExample)}`,
    "",
    ...kept.filter((line) => !own.includes(line)).map((line) => line.raw),
    "",
    "# Made or worked out by foxden; leave these as they are.",
    ...own.map((line) => line.raw),
    "",
  ].join("\n");
}

/** A new install of this product is given automatic updates: it has an updater, and the updater reads the key. */
export function startsAutoUpdating(manifest: Manifest): boolean {
  return manifest.updater !== undefined && manifest.updater.appId !== ARCTIC_APP_ID && manifest.updater.manualOnly !== true;
}

/**
 * The ordered `seed_kv` ops for one run (install.sh:278-319). Per `kind`:
 *  - `generated`+`hex32`  → only when not operator data (always when fresh, on
 *    a re-run only if unset or example-identical); never regenerates a secret.
 *  - `generated`+`bcrypt` → always, every `$` doubled (env_file interpolation
 *    trap, install.sh:256-257).
 *  - `derived` from `adminEmail` → the generated rule (seeded once, then kept).
 *  - `derived`/`prompted` → always; `template` resolves in a SECOND pass after
 *    generated rows settle, so `${…}` reads this run's secret, not "".
 *  - `fixed`     → the generated rule, and only when the value would change.
 *  - `immutable` → only when unset (decision C: `.env` wins, doctor reports).
 */
export function seedOpsFor(input: SeedInput): SeedOp[] {
  const { manifest, answers, secrets, basicAuthHash, overlayId, current } = input;
  const exampleValues = input.exampleValues ?? {};
  const fresh = input.fresh ?? false;
  const domain = answers.domain ?? "";
  const adminEmail = answers.adminEmail ?? "";
  const company = input.company ?? companyDomain(answers) ?? "";
  if (!fresh && input.pairing) assertPairing(manifest, current, input.pairing);
  const ops: SeedOp[] = [];
  /** key → the value THIS run settles, so the template pass is not stale. */
  const seeded: Record<string, string> = {};
  const push = (key: string, value: string): void => {
    ops.push({ key, value });
    seeded[key] = value;
  };

  /** "Did an operator actually set this?": no when fresh, unset, or identical
   * to the shipped example (a surviving placeholder is still a placeholder). */
  const notOperatorSet = (key: string): boolean => {
    if (fresh) return true;
    if (input.pairing?.[key] !== undefined && configured(current[key]) === undefined) return true;
    if (isUnset(current[key])) return true;
    const example = exampleValues[key];
    return example !== undefined && current[key] === example;
  };

  for (const row of manifest.env) {
    switch (row.kind) {
      case "generated": {
        if (row.gen === "hex32") {
          if (notOperatorSet(row.key)) {
            push(row.key, secrets[row.key] ?? hex32());
          }
        } else {
          const value = row.escape === "compose-dollar" ? composeDollarEscape(basicAuthHash) : basicAuthHash;
          push(row.key, value);
        }
        break;
      }
      case "derived": {
        if (row.initialOnly && !fresh) break;
        if (row.from === "template") break; // second pass, below
        // Seeded once, then the operator's: see `seededOnce` for which rows
        // and why. A single admin ADDRESS is not one of them: freezing those
        // left a mistyped one unreachable, since `config set` sends it here.
        if (seededOnce(row) && !notOperatorSet(row.key)) break;
        // The sender address (Corsac's EMAIL_FROM) starts as the admin's and then is whatever `foxden settings email
        // --from` made it: a re-run must not put mail back on the admin's own mailbox.
        if (row.key === manifest.email?.fromEnv && !notOperatorSet(row.key)) break;
        const source = row.from === "domain" ? domain : adminEmail;
        const value =
          row.shape === "https-url"
            ? `https://${source}`
            : row.shape === "email-domain"
              ? company
              : row.shape === "org-id"
                ? orgIdForDomain(company)
                : source;
        push(row.key, value);
        break;
      }
      case "prompted": {
        // `answerKey` is the linkage (schema.ts); a row without one is left alone.
        if (row.answerKey === undefined || answers[row.answerKey] === undefined) break;
        // A blank optional answer writes nothing where nothing is set, and never clears an operator's value (a hand-set
        // Google client, say), as the blank rclone remote below does not.
        if (answers[row.answerKey] === "" && row.optional && (isUnset(current[row.key]) || !notOperatorSet(row.key))) break;
        push(row.key, answers[row.answerKey] ?? "");
        break;
      }
      case "fixed": {
        // Empty or absent profiles on an existing box deliberately disable
        // optional services, including the private stack's TLS proxy.
        if (row.key === "COMPOSE_PROFILES" && !fresh) break;
        const stripped = (current[row.key] ?? "").replace(/#.*$/, "").trim();
        if (notOperatorSet(row.key) && stripped !== row.value) push(row.key, row.value);
        break;
      }
      case "immutable": {
        if (isUnset(current[row.key])) push(row.key, row.value);
        break;
      }
      case "optional":
        break;
    }
  }

  // Template rows resolve AFTER generated ones: this run wins, operator values survive.
  for (const row of manifest.env) {
    if (row.kind !== "derived" || row.from !== "template") continue;
    const value = row.template!.replace(/\$\{([A-Z][A-Z0-9_]*)\}/g, (_, key: string) =>
      seeded[key] ?? (!isUnset(current[key]) ? current[key]!.trim() : secrets[key] ?? ""),
    );
    push(row.key, value);
  }

  // T9(b). `unmanaged` in the manifest because the values are operator-set. A
  // blank rclone remote is skipped, so a re-run never clobbers a hand-set one.
  if (answers.backupPassphraseFile) {
    ops.push({ key: "BACKUP_PASSPHRASE_FILE", value: answers.backupPassphraseFile });
  }
  if (answers.backupRcloneRemote) {
    ops.push({ key: "BACKUP_RCLONE_REMOTE", value: answers.backupRcloneRemote });
  }

  // Automatic updates, on a new install only: the key `foxden update --auto on` writes, for every product with a
  // updater. Arctic is left alone (its switch is in the app, Settings → Updates, and its updater ignores the key).
  // `foxden update --auto off` switches it off.
  if (input.newInstall && startsAutoUpdating(manifest)) push(AUTO_UPDATE_KEY, "1");

  // The version pin (blocker 2). Gated on the manifest's `TAG` row; never
  // rewritten, because a set TAG is `update`'s or the operator's.
  if (input.tag !== undefined && manifest.env.some((row) => row.key === "TAG") && (fresh || isUnset(current.TAG))) {
    ops.push({ key: "TAG", value: input.tag });
  }
  if (input.composeFile !== undefined && manifest.env.some((row) => row.key === "COMPOSE_FILE")) {
    const stripped = (current.COMPOSE_FILE ?? "").replace(/#.*$/, "").trim();
    if (fresh || stripped !== input.composeFile) ops.push({ key: "COMPOSE_FILE", value: input.composeFile });
  }

  // The box's one Postgres: named only for a product this run put on it, beside its overlay in COMPOSE_FILE above.
  if (input.boxPostgres !== undefined && manifest.env.some((row) => row.key === "BOX_POSTGRES") && notOperatorSet("BOX_POSTGRES")) {
    ops.push({ key: "BOX_POSTGRES", value: input.boxPostgres });
  }

  // Existing pairing values were checked above. A generated row already
  // took its value from `secrets`, and derived origins came from the answers;
  // fill only missing values for the rest.
  for (const [key, value] of Object.entries(input.pairing ?? {})) {
    if (manifest.env.some((row) => row.key === key && (row.kind === "generated" || row.kind === "derived"))) continue;
    if (notOperatorSet(key)) ops.push({ key, value });
  }

  // The suite-wide people and AI answers. An existing value is the operator's and stays.
  for (const [key, value] of Object.entries(input.settings ?? {})) {
    if (notOperatorSet(key)) ops.push({ key, value });
  }

  // T9(a). Not a compose variable: a greppable record of which overlay this
  // install runs, so `status`/`update` need not re-derive it from hardware.
  if (overlayId) {
    ops.push({ key: "FOXDEN_OVERLAYS", value: overlayId });
  }

  return ops;
}

// Small helpers shared by the steps

/** Stage one embedded product file. Root-run scripts are 0700 root:root, never 0755. */
async function stageFile(
  ctx: ExecContext,
  productId: string,
  src: string,
  dst: string,
  mode = 0o640,
): Promise<void> {
  await ctx.write(dst, stackFile(productId, src), mode);
}

/** The cron markers `buildPlan` branches on. `cronMarkersPresent` fills
 * `InitFacts.cronMarkersPresent` from every place a schedule can live. */
const CRON_MARKERS = ["disk-guard.sh", "calendar-sync"] as const;

export async function cronMarkersPresent(runner: CommandRunner): Promise<string[]> {
  const present: string[] = [];
  for (const marker of CRON_MARKERS) {
    if ((await gatherCronSchedules(runner, marker)).length > 0) present.push(marker);
  }
  return present;
}

/**
 * install.sh's grep-before-append cron idiom (install.sh:240-242): write back
 * only when the marker is absent. KNOWN HOLE: read-modify-write with **no
 * lock**, so two concurrent `init` runs drop each other's line (13-hostile-sre
 * F2); verify-after-write catches a discarding daemon, not the other run, and
 * the real fix is one box-level lock. The guard is `gatherCronSchedules`
 * (commands/backup.ts), the one reader that also greps `/etc/crontab`,
 * `/etc/cron.d`, `/etc/cron.*` and systemd units (a `/etc/cron.d` entry made
 * `--resume` install a SECOND backup, F3) and skips comment lines.
 */
export async function installCron(
  ctx: ExecContext,
  marker: string,
  lines: readonly string[],
): Promise<StepOutcome> {
  const found = await gatherCronSchedules({ run: (argv, opts) => ctx.probe(argv, opts) }, marker);
  if (found.length > 0) {
    const where = [...new Set(found.map((f) => f.source))].join(", ");
    return { changed: false, note: `cron already installed (${marker}), in ${where}` };
  }
  const current = await ctx.probe(["crontab", "-l"]);
  const existing = current.code === 0 ? current.stdout : "";
  const body = `${existing.replace(/\n*$/, "")}\n${lines.join("\n")}\n`.replace(/^\n/, "");
  const res = await ctx.mutate(["crontab", "-"], { stdin: body });
  // A refused table (no daemon, full disk, bad line) once read as "cron installed".
  if (res.code !== 0) {
    throw new Error(`foxden install: \`crontab -\` refused the new table (${marker}):\n${res.stderr.trim() || res.stdout.trim() || `exit ${res.code}`}`);
  }
  // Verify-after-write: a zero exit from `crontab -` is not proof.
  const after = await ctx.probe(["crontab", "-l"]);
  if (after.code === 0 && !after.stdout.includes(marker)) {
    throw new Error(
      `foxden install: \`crontab -\` exited 0 but the new table does not contain ${marker}.\n` +
        "Something else rewrote root's crontab during this run (a second `foxden install`?).\n" +
        "Check it with `crontab -l`, then run `foxden install` again.",
    );
  }
  return { changed: true, note: `cron installed (${marker})` };
}

/** The weekly drill slot: the nightly's minute (already staggered, so four
 * products do not integrity-check at once), 03:00 Sunday, the fleet's drill
 * window. Odd schedules fall back. */
export function weeklyDrillCron(nightly: string): string {
  const m = nightly.match(/^(\d{1,2}) \d{1,2} \* \* \*$/);
  return m ? `${m[1]} 3 * * 0` : "10 3 * * 0";
}

/** Writes only when the content would change. */
async function writeIfDifferent(
  ctx: ExecContext,
  target: string,
  content: string,
  mode: number | undefined,
  unchangedNote: string,
): Promise<StepOutcome> {
  const current = await ctx.read(target);
  if (current === content) return { changed: false, note: unchangedNote };
  await ctx.write(target, content, mode);
  return { changed: true };
}

/** A failed command, framed as `restart.ts` frames docker's (audit 12.5): one
 * sentence, the tool's words indented and attributed, one `→` remedy: so
 * foxden's message and the subprocess's are not indistinguishable. */
export function commandFailure(what: string, res: RunResult, remedy: string, speaker = "it said"): string {
  // The tool's words are the box's bytes: where an OSC 52 would sit (term/untrusted.ts).
  const said = stripEscapes(res.stderr.trim() || res.stdout.trim()).trimEnd();
  return (
    `foxden install: ${what} (exit ${res.code}).\n` +
    (said ? `  ${speaker}:\n${said.split("\n").map((l) => `    ${l}`).join("\n")}\n` : "") +
    `  → ${remedy}`
  );
}

/** `ctx.mutate`, but a non-zero exit ends the run. `apt-deps`, `docker-install`
 * and `firewall` returned `{changed: true}` regardless, so a failed install got
 * a tick (20.F2); install.sh runs under `set -euo pipefail`. Opt out per-site. */
export async function mustMutate(ctx: ExecContext, argv: readonly string[], opts?: RunOptions): Promise<RunResult> {
  const res = await ctx.mutate([...argv], opts);
  if (res.code !== 0) {
    throw new Error(
      commandFailure(
        `\`${argv.join(" ")}\` failed`,
        res,
        "fix what it names on the server, then run `foxden install` again; the steps already done are not repeated",
      ),
    );
  }
  return res;
}

/** A docker call whose failure ends the run in docker's own words (`commandFailure`). An `up -d` that made a container
 * and did not start it runs once more: a recreate stopped half way (^C while the old container stops) leaves two, and
 * the next `up -d` tidies them, exits 0 and starts neither (seen with Compose 5.8.1). */
async function dockerMust(ctx: ExecContext, argv: string[], what: string, remedy: string, opts?: MutateOptions): Promise<RunResult> {
  const res = await ctx.mutate(argv, opts);
  if (res.code !== 0) throw new Error(commandFailure(what, res, remedy, "docker said"));
  const up = argv[0] === "docker" && argv[1] === "compose" ? argv.indexOf("up") : -1;
  if (up === -1 || (await ctx.probe([...argv.slice(0, up), "ps", "-a", "--status", "created", "-q"], opts)).stdout.trim() === "") return res;
  const again = await ctx.mutate(argv.filter((a) => a !== "--force-recreate"), opts);
  if (again.code !== 0) throw new Error(commandFailure(what, again, remedy, "docker said"));
  return again;
}

// Which docker apt repo this box gets (audit 20.F1)

/** download.docker.com's repo path. install.sh hard-codes `linux/ubuntu`
 * (158-161) but doctor certifies Debian, where that 404s on the codename:
 * failing at `apt-get update` on a box just called certified (20.F1). */
export function dockerAptFlavour(osRelease: string | null): "ubuntu" | "debian" {
  const map = osReleaseMap(osRelease);
  const id = (map.ID ?? "").toLowerCase();
  if (id === "debian") return "debian";
  if (id === "ubuntu") return "ubuntu";
  const like = (map.ID_LIKE ?? "").toLowerCase().split(/\s+/);
  if (like.includes("ubuntu")) return "ubuntu";
  if (like.includes("debian")) return "debian";
  return "ubuntu";
}

/** The release codename to pin the repo at. `lsb_release -cs` (install.sh:160)
 * needs a package absent on minimal Debian, while `/etc/os-release` carries it
 * everywhere: so ask the file first, `lsb_release` second. */
export function osReleaseCodename(osRelease: string | null): string | null {
  const map = osReleaseMap(osRelease);
  const value = (map.VERSION_CODENAME ?? map.UBUNTU_CODENAME ?? "").trim();
  return value === "" ? null : value;
}

/** `/etc/os-release` as a plain map; local because host-facts.ts drops the codename. */
function osReleaseMap(text: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of (text ?? "").split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[line.slice(0, eq).trim()] = value;
  }
  return out;
}

/** install.sh:152-153 plus `rclone`: without it `init` seeds
 * `BACKUP_RCLONE_REMOTE` and a cron whose `rclone copy` silently fails, so no
 * off-site backup ever happens (16-HIGH 7.3). 20 MB, installed always. */
const APT_PACKAGES = [
  "ca-certificates",
  "curl",
  "gnupg",
  "lsb-release",
  "ufw",
  "openssl",
  "rclone",
  // Not in install.sh (Ubuntu Server). Debian's minimal image ships no cron
  // daemon, so backup and drill write a crontab nothing reads (20.F13b).
  "cron",
] as const;

const DOCKER_PACKAGES = ["docker-ce", "docker-ce-cli", "containerd.io", "docker-buildx-plugin", "docker-compose-plugin"] as const;

/** `apt-get update`, then install, non-interactively. `mustMutate`: a failed
 * `apt-get install` once got a tick and the run went on (20.F2). */
async function aptInstall(ctx: ExecContext, packages: readonly string[]): Promise<void> {
  const env = { DEBIAN_FRONTEND: "noninteractive" };
  await mustMutate(ctx, ["apt-get", "update", "-qq"], { env });
  await mustMutate(ctx, ["apt-get", "install", "-y", "--no-install-recommends", ...packages], { env });
}

const DAEMON_JSON = `{
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "3" }
}
`;

const JOURNALD_CAP = "[Journal]\nSystemMaxUse=200M\n";

// buildPlan

export function buildPlan(
  manifest: Manifest,
  answers: Answers,
  facts: InitFacts,
  options: PlanOptions,
): Plan {
  const { installDir } = options;
  const suite = options.suite ?? (() => {
    const ai = aiFor([{ manifest, facts }], answers);
    return { keys: ai.keys[manifest.id] ?? {}, notes: ai.notes[manifest.id] ?? [] };
  })();
  const sharedArctic = manifest.id === "recall" && manifest.ingress.mode === "shared";
  if (manifest.id === "recall" && !sharedArctic && effectiveValue(facts.envValues[INGRESS_KEY] ?? "") === "shared") {
    throw new Error("This Arctic uses the shared suite proxy. Re-run the combined selection; standalone init cannot change its layout.");
  }
  const overlay = overlayForTier(manifest, facts.tier);
  // A product goes onto the box's one Postgres when it is installed fresh, or already names it. One that exists and
  // runs its own `db` is never moved by a re-run: its data is `box-postgres.sh adopt`'s to carry across.
  const boxSpec = manifest.stack.boxPostgres;
  const onBox = boxSpec !== undefined && (options.force || !facts.envExists || !isUnset(facts.envValues.BOX_POSTGRES));
  const composeFiles = [...manifest.stack.composeFiles, ...(overlay ? [overlay.file] : []), ...(onBox ? [boxSpec.overlay] : [])];
  const profiles = !facts.envExists || options.force
    ? manifest.stack.profiles.join(",")
    : effectiveValue(facts.envValues.COMPOSE_PROFILES ?? "");
  const composeEnvironment = { COMPOSE_PROFILES: profiles };
  const profileFlags = profiles.split(",").map((p) => p.trim()).filter(Boolean).flatMap((p) => ["--profile", p]);
  const composeArgv = (...tail: string[]): string[] => [
    ...composeBaseArgv(installDir, composeFiles),
    ...profileFlags,
    ...tail,
  ];

  const secrets: Record<string, string> = {};
  for (const row of manifest.env) {
    if (row.kind === "generated" && row.gen === "hex32") secrets[row.key] = options.pairing?.[row.key] ?? hex32();
  }

  // Everything Arctic-shaped the manifest schema does not carry yet: the
  // Caddyfile + cleanup, the disk guard, the calendar cron: is recall-only.
  const isRecall = manifest.id === "recall";
  const hasBcryptRow = manifest.env.some((row) => row.kind === "generated" && row.gen === "bcrypt");
  // Minted with the plan, like the hex32 secrets, so running the step again writes the same pair.
  const vapid = vapidPair();
  const backupLog = manifest.backup.logPath ?? `/var/log/${manifest.stack.name}-backup.log`;

  const envPath = `${installDir}/.env`;
  const examplePath = `${installDir}/${path.basename(manifest.envExample)}`;
  const freshEnv = options.force || !facts.envExists;
  const installTag = options.tag ?? TAG_UNRESOLVED;
  // What the review says about TAG: pinned commit, why unpinned, or pin stays.
  const existingTag = freshEnv ? "" : (facts.envValues.TAG ?? "").replace(/#.*$/, "").trim();
  const tagPreview = !manifest.env.some((row) => row.key === "TAG")
    ? null
    : existingTag !== ""
      ? `TAG=${existingTag} stays as it is (foxden update moves it)`
      : installTag.pinned
        ? installTag.notice
          ? `pin TAG=${installTag.tag}; ${installTag.notice}`
          : `pin TAG=${installTag.tag} (the commit :latest resolves to today; foxden update moves it)`
        : `TAG=latest (unpinned): ${installTag.why}`;

  const steps: PlanStep[] = [];

  steps.push({
    id: "apt-deps",
    title: "Install OS packages",
    mutating: true,
    preview: ["apt-get update", `apt-get install ${APT_PACKAGES.join(" ")}`],
    async execute(ctx) {
      await aptInstall(ctx, APT_PACKAGES);
      return { changed: true };
    },
  });

  steps.push({
    id: "docker-install",
    title: "Install Docker CE + the compose plugin",
    mutating: !facts.dockerPresent,
    preview: facts.dockerPresent
      ? ["docker is already installed, skipped"]
      : [
          "add download.docker.com's apt keyring and repo",
          `apt-get install ${DOCKER_PACKAGES.join(" ")}`,
        ],
    async execute(ctx) {
      if (facts.dockerPresent) return { changed: false, note: "docker already installed" };
      // Every product is planned before apply. An earlier product may have
      // installed Docker since these facts were collected.
      if ((await ctx.probe(["docker", "--version"])).code === 0) {
        return { changed: false, note: "docker installed by an earlier step" };
      }
      // From /etc/os-release, not install.sh's `ubuntu` + `lsb_release -cs` (20.F1).
      const osRelease = await ctx.read("/etc/os-release");
      const flavour = dockerAptFlavour(osRelease);
      const arch = (await ctx.probe(["dpkg", "--print-architecture"])).stdout.trim();
      const codename =
        osReleaseCodename(osRelease) ?? (await ctx.probe(["lsb_release", "-cs"])).stdout.trim();
      if (codename === "") {
        throw new Error(
          "foxden install: this server does not say which release it is; neither /etc/os-release's\n" +
            "VERSION_CODENAME nor `lsb_release -cs` answered, and docker's apt repo is pinned by\n" +
            "codename. Without it the repo line would be silently wrong.\n" +
            "  → install docker yourself, then run `foxden install` again (it skips this step\n" +
            "    once docker is present)",
        );
      }

      await mustMutate(ctx, ["install", "-m", "0755", "-d", "/etc/apt/keyrings"]);
      // The key travels on stdin: no window where it sits unowned in /tmp.
      const key = await mustMutate(ctx, ["curl", "-fsSL", `https://download.docker.com/linux/${flavour}/gpg`]);
      await mustMutate(ctx, ["gpg", "--batch", "--yes", "--dearmor", "-o", "/etc/apt/keyrings/docker.gpg"], { stdin: key.stdout });
      await mustMutate(ctx, ["chmod", "a+r", "/etc/apt/keyrings/docker.gpg"]);

      await ctx.write(
        "/etc/apt/sources.list.d/docker.list",
        `deb [arch=${arch} signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/${flavour} ${codename} stable\n`,
      );

      await aptInstall(ctx, DOCKER_PACKAGES);
      return { changed: true };
    },
  });

  steps.push({
    id: "docker-daemon-json",
    title: "Cap Docker container logs (3 × 10 MB)",
    mutating: !facts.daemonJsonExists,
    preview: facts.daemonJsonExists
      ? ["/etc/docker/daemon.json already exists, left alone"]
      : ["write /etc/docker/daemon.json (json-file, max-size 10m, max-file 3)", "systemctl reload docker"],
    async execute(ctx) {
      if (facts.daemonJsonExists) {
        return { changed: false, note: "/etc/docker/daemon.json exists, left as the operator set it" };
      }
      await ctx.mkdir("/etc/docker");
      await ctx.write("/etc/docker/daemon.json", DAEMON_JSON);
      const reload = await ctx.mutate(["systemctl", "reload", "docker"]);
      if (reload.code !== 0) await ctx.mutate(["systemctl", "restart", "docker"]);
      return { changed: true };
    },
  });

  steps.push({
    id: "journald-cap",
    title: "Cap journald at 200 MB",
    mutating: !facts.journaldCapPresent,
    preview: ["write /etc/systemd/journald.conf.d/00-size-cap.conf", "systemctl restart systemd-journald"],
    async execute(ctx) {
      await ctx.mkdir("/etc/systemd/journald.conf.d");
      const result = await writeIfDifferent(
        ctx,
        "/etc/systemd/journald.conf.d/00-size-cap.conf",
        JOURNALD_CAP,
        undefined,
        "journald cap already in place",
      );
      if (!result.changed) return result;
      // install.sh tolerates failure here (`|| true`).
      await ctx.mutate(["systemctl", "restart", "systemd-journald"]);
      return { changed: true };
    },
  });

  steps.push(
    firewallStep(
      "Configure the firewall (ufw)",
      manifest.ports.map((p) => `${p}/tcp`),
      options.resetFirewall === true,
      options.sshPort ?? null,
      options.env,
    ),
  );

  // --- 5. Stage the stack (install.sh:206-227) -----------------------------
  // No checkout to copy from, so install.sh's `fetch()` always curls (210-217).
  const stagedFiles: Array<[src: string, dst: string]> = [
    ...manifest.stack.composeFiles.map((f): [string, string] => [f, `${installDir}/${f}`]),
    [path.basename(manifest.envExample), examplePath],
    ...(isRecall ? [["infra/caddy/Caddyfile", `${installDir}/infra/caddy/Caddyfile`] as [string, string]] : []),
    // What a compose file names beside itself (Library's renderer profile), at the same relative path.
    ...manifest.stack.files.map((f): [string, string] => [f, `${installDir}/${f}`]),
  ];
  if (overlay) stagedFiles.push([overlay.file, `${installDir}/${overlay.file}`]); // T9(a)
  if (onBox) stagedFiles.push([boxSpec.overlay, `${installDir}/${boxSpec.overlay}`]);

  steps.push({
    id: "stage-files",
    title: `Stage the stack into ${installDir}`,
    mutating: true,
    preview: [
      ...stagedFiles.map(([src]) => `write ${src} (from this binary)`),
      ...(overlay
        ? [
            `overlay ${overlay.file} selected: this server fits the "${facts.tier}" tier, and every compose call uses it`,
          ]
        : []),
      ...(onBox ? [`overlay ${boxSpec!.overlay} selected: ${manifest.title}'s database lives on the shared Postgres (${BOX_CONTAINER}), and every compose call uses it`] : []),
      ...(isRecall ? ["remove the pre-consolidation compose files, if any"] : []),
    ],
    async execute(ctx) {
      await ctx.mkdir(installDir);
      if (onBox) await ctx.mkdir(`${installDir}/${path.posix.dirname(boxSpec.overlay)}`);
      if (isRecall) await ctx.mkdir(`${installDir}/infra/caddy`);
      for (const dir of new Set(manifest.stack.files.map((f) => path.posix.dirname(f)).filter((d) => d !== "."))) await ctx.mkdir(`${installDir}/${dir}`);
      for (const [src, dst] of stagedFiles) await stageFile(ctx, manifest.id, src, dst);
      if (isRecall) {
        const stale = ["docker-compose.deploy.yml", "docker-compose.stt.yml", "docker-compose.scale.yml", "recall.conf.template"];
        await mustMutate(ctx, ["rm", "-f", ...stale.map((f) => `${installDir}/${f}`)]);
      }
      return { changed: true, note: overlay ? `staged with the ${overlay.id} overlay` : undefined };
    },
  });

  // --- 6. Disk guard + cron (install.sh:236-242), only Arctic ships one.
  if (isRecall)
  steps.push({
    id: "disk-guard",
    title: "Install the daily disk guard",
    mutating: !facts.cronMarkersPresent.includes("disk-guard.sh"),
    preview: ["write scripts/disk-guard.sh (from this binary)", "install the 17:04 daily cron (if absent)"],
    async execute(ctx) {
      await ctx.mkdir(`${installDir}/scripts`);
      await stageFile(ctx, manifest.id, "scripts/disk-guard.sh", `${installDir}/scripts/disk-guard.sh`, 0o700);
      return installCron(ctx, "disk-guard.sh", [
        `# ${manifest.name} disk safety-net: prune Docker cruft before the root disk fills.`,
        `17 4 * * * ${installDir}/scripts/disk-guard.sh`,
      ]);
    },
  });

  const backupScript = `${installDir}/${manifest.backup.script}`;
  const drillScript = `${installDir}/deploy/restore-verify.sh`;
  // `foxden restore` refuses "not installed" without this (audit blocker 1).
  const restoreScript = `${installDir}/deploy/restore.sh`;
  const drillCron = weeklyDrillCron(manifest.backup.cron);
  const drillLog = `/var/log/${manifest.stack.name}-restore-verify.log`;
  // The products still moving majors (M0a.6) carry the upgrade script beside the backup scripts, as deploys put it.
  const stagesUpgrade = hasStackFile(manifest.id, PG_UPGRADE_SCRIPT);
  // The five template products' backup.sh/restore.sh are shims that source this body;
  // staging one without the other would leave the box's backup refusing at its
  // first BR_* check.
  const stagesBackupBody = hasStackFile(manifest.id, "deploy/backup-restore.sh");
  // A passphrase the operator already holds, read here and placed on the box
  // instead of a fresh one (box-path.ts): so their escrowed copy is the key.
  const importedPassphrase = answers.backupPassphraseFile
    ? options.importedFiles?.[answers.backupPassphraseFile]
    : undefined;
  steps.push({
    id: "backup-install",
    title: "Install backups (script, cron, passphrase, weekly drill)",
    mutating: true,
    preview: [
      `write ${manifest.backup.script}, deploy/restore.sh, deploy/restore-verify.sh and the drill it sources, deploy/restore-drill.sh (from this binary)`,
      ...(stagesUpgrade ? [`write ${PG_UPGRADE_SCRIPT} (from this binary): the Postgres major upgrade, run only by a person`] : []),
      ...(stagesBackupBody ? [`write deploy/backup-restore.sh (from this binary): the shared body backup.sh and restore.sh source`] : []),
      `install the ${manifest.backup.cron} nightly backup root cron (if absent)`,
      `install the ${drillCron} weekly restore-drill root cron (if absent)`,
      ...(answers.backupPassphraseFile
        ? [
            facts.passphraseFileExists
              ? `use the existing passphrase file ${answers.backupPassphraseFile}`
              : importedPassphrase !== undefined
                ? `copy ${importedPassphrase.from} (on this machine) to ${answers.backupPassphraseFile} (mode 0600)`
                : `generate ${answers.backupPassphraseFile} (mode 0600); escrow it, it is the only key to every backup`,
          ]
        : ["BACKUP_PASSPHRASE_FILE stays operator-set (see the app's .env)"]),
    ],
    async execute(ctx) {
      await ctx.mkdir(`${installDir}/deploy`);
      await stageFile(ctx, manifest.id, manifest.backup.script, backupScript, 0o700);
      await stageFile(ctx, manifest.id, "deploy/restore-drill.sh", `${installDir}/deploy/restore-drill.sh`, 0o644);
      await stageFile(ctx, manifest.id, "deploy/restore-verify.sh", drillScript, 0o700);
      await stageFile(ctx, manifest.id, "deploy/restore.sh", restoreScript, 0o700);
      if (stagesBackupBody) await stageFile(ctx, manifest.id, "deploy/backup-restore.sh", `${installDir}/deploy/backup-restore.sh`, 0o644);
      if (stagesUpgrade) await stageFile(ctx, manifest.id, PG_UPGRADE_SCRIPT, `${installDir}/${PG_UPGRADE_SCRIPT}`, 0o700);

      const passFile = answers.backupPassphraseFile;
      let generated = false;
      if (passFile && !(await ctx.exists(passFile))) {
        await ctx.mkdir(path.dirname(passFile));
        // CSPRNG hex, not openssl: the passphrase never becomes command output.
        await ctx.write(passFile, importedPassphrase?.content ?? `${hex32()}\n`, 0o600);
        generated = true;
      }

      // ABSOLUTE marker path: every manifest names the same relative
      // `deploy/backup.sh`, so a relative marker would satisfy every later
      // product. `COMPOSE_DIR` because cron runs bare (audit D F1/F7).
      const cron = await installCron(ctx, backupScript, [
        `# ${manifest.name} nightly encrypted backup (foxden init); restore drill: ${drillScript}`,
        `${manifest.backup.cron} COMPOSE_DIR=${installDir} ${backupScript} >> ${backupLog} 2>&1`,
      ]);

      // The WEEKLY RESTORE DRILL, beside the backup it proves: an unrestored
      // backup is a claim, and boxes got none unless a human typed `foxden
      // backup --verify` (16-HIGH 7.1). Own marker, so old boxes gain it.
      const drill = await installCron(ctx, drillScript, [
        `# ${manifest.name} weekly restore drill (foxden init): proves the nightly backup restores`,
        `${drillCron} COMPOSE_DIR=${installDir} ${drillScript} >> ${drillLog} 2>&1`,
      ]);

      return {
        changed: cron.changed || drill.changed || generated,
        note: generated
          ? importedPassphrase !== undefined
            ? `passphrase copied from ${importedPassphrase.from} to ${passFile}`
            : `passphrase generated at ${passFile}; escrow it today`
          : cron.changed || drill.changed
            ? `nightly backup + weekly restore drill installed`
            : cron.note,
      };
    },
  });

  // --- 7. Basic-Auth bcrypt hash (install.sh:256-257), only when the
  // manifest hashes one (Arctic's interim gate).
  if (hasBcryptRow)
  steps.push({
    id: "basic-auth-hash",
    title: "Hash the Basic-Auth password",
    mutating: true,
    // By digest (src/stack/images.ts): the operator's password is on its stdin.
    preview: [`docker run --rm -i ${CADDY_IMAGE} caddy hash-password (password on stdin, never argv)`],
    async execute(ctx) {
      // caddy reads stdin up to a newline and treats EOF before one as an
      // error ("Error: EOF"), so the password is sent as a line. install.sh's
      // `printf '%s'` had the same gap; the pinned caddy image refuses it.
      const res = await ctx.mutate(["docker", "run", "--rm", "-i", CADDY_IMAGE, "caddy", "hash-password"], {
        stdin: `${answers.basicAuthPass ?? ""}\n`,
      });
      if (res.code !== 0) {
        throw new Error(
          `foxden install: could not hash the Basic-Auth password (caddy hash-password exited ${res.code}).\n` +
            `${stripEscapes(res.stderr).trim()}\nCheck Docker can pull ${CADDY_IMAGE}, then run \`foxden install\` again.`,
        );
      }
      ctx.shared.basicAuthHash = res.stdout.trim();
      return { changed: true, note: "bcrypt hash computed" };
    },
  });

  steps.push({
    id: "env-seed",
    title: freshEnv ? "Write .env with fresh secrets" : "Update .env (existing secrets preserved)",
    mutating: true,
    preview: [
      ...(freshEnv
        ? [
            `write ${envPath} (mode 0600): what is set, and nothing else; every setting is explained in ${examplePath}`,
            `generate ${Object.keys(secrets).join(", ")}`,
            `set the domain/email/registry${hasBcryptRow ? "/Basic-Auth" : ""} values from your answers`,
            ...(!facts.envExists && startsAutoUpdating(manifest)
              ? ["switch automatic updates on: each new build, snapshot first, rolled back if unhealthy (foxden update --auto off stops them)"]
              : []),
          ]
        : [
            `${envPath} exists; every existing secret is preserved`,
            "only the values from your answers are updated; blank keys are backfilled",
            "STACK_NAME is never rewritten on an existing install",
          ]),
      ...linkPreview(manifest, options.linkPeers),
      ...(Object.keys(options.linkPeers ?? {}).length + (options.installedSiblings?.length ?? 0) > 1 ? [
        "tell it the other apps' addresses (CODEFOX_SUITE and their *_ORIGIN); a value you set by hand is kept",
      ] : []),
      ...(options.pairing ? [
        "pair with the customer Admin; refuse conflicting existing identity settings",
        ...(manifest.id === "recall" ? ["keep Arctic self-hosted; retain its existing access gate"] : []),
      ] : []),
      ...(Object.keys(suite.keys).length === 0 ? [] : [`set ${Object.keys(suite.keys).join(", ")} from your answers; a value already set is kept`]),
      ...(manifest.unmanaged.includes("VAPID_PRIVATE_KEY") ? ["mint a web-push (VAPID) key pair when it has none, so browser notifications work"] : []),
      ...(manifest.id !== "management" && manifest.email?.resendApiKeyEnv && answers.resendFromEmail?.trim() && answers.resendApiKey?.trim()
        ? ["send mail with the Resend sender and key given for Admin, unless it holds a key of its own"]
        : []),
      ...suite.notes,
      ...(tagPreview === null ? [] : [tagPreview]),
      ...(manifest.env.some((row) => row.key === "COMPOSE_FILE") ? [`COMPOSE_FILE=${composeFiles.join(":")}`] : []),
      ...(onBox ? [`BOX_POSTGRES=${BOX_CONTAINER}, where nothing names another server`] : []),
      "comment out every optional key left blank, so the container sees it unset rather than empty",
    ],
    async execute(ctx) {
      const onDisk = await ctx.read(envPath);
      if (sharedArctic) {
        if (freshEnv && onDisk !== null) throw new Error("Arctic configuration appeared after planning. Re-run init to review the existing installation.");
        if (!freshEnv) assertSharedInstallation(manifest, onDisk === null ? {} : kvValues(parseEnv(onDisk)));
      }
      const previous = freshEnv ? null : onDisk;
      let base: string;
      if (previous === null) {
        const example = await ctx.read(examplePath);
        if (example === null) {
          throw new Error(
            `foxden install: ${examplePath} is missing; the staging step must run before .env can be written. Run \`foxden install\` again.`,
          );
        }
        base = example;
      } else {
        base = previous;
      }

      const baseLines = parseEnv(base);
      const current = kvValues(baseLines);
      // The example's own values, for re-run placeholder detection.
      const exampleText = previous === null ? base : await ctx.read(examplePath);
      const exampleValues = exampleText === null ? {} : kvValues(parseEnv(exampleText));

      const ops = seedOpsFor({
        manifest,
        answers,
        secrets,
        basicAuthHash: ctx.shared.basicAuthHash ?? "",
        overlayId: overlay?.id ?? null,
        current,
        exampleValues,
        fresh: previous === null,
        // Planned on a box with no `.env` for this product: a `--force` over one that exists is not a new install.
        newInstall: !facts.envExists && previous === null,
        tag: installTag.tag,
        pairing: options.pairing,
        ...(options.company ? { company: options.company } : {}),
        settings: suite.keys,
        composeFile: composeFiles.join(":"),
        ...(onBox ? { boxPostgres: BOX_CONTAINER } : {}),
      });
      ops.push(...(await linkOpsFor(ctx, manifest, previous === null ? {} : current, options.linkPeers, options.boxKeyPath)));
      if (options.registry && effectiveValue((previous === null ? {} : current)[manifest.images.registryEnv] ?? "").trim() === "") {
        ops.push({ key: manifest.images.registryEnv, value: options.registry });
      }
      const suitePeers = { ...(await ownOrigins(ctx, options.installedSiblings ?? [])), ...options.linkPeers };
      ops.push(...suiteOps(manifest.id, previous === null ? {} : current, suitePeers, options.installedPeers));
      ops.push(...mailOpsFor(manifest, { ...(previous === null ? {} : current), ...Object.fromEntries(ops.map((op) => [op.key, op.value])) }, answers));
      ops.push(...vapidOpsFor(manifest, previous === null ? {} : current, answers.adminEmail, vapid));
      const seededLines = applySeedOps(baseLines, ops);
      const next = previous === null ? newEnv(manifest, installDir, seededLines) : serializeEnv(commentOutBlankOptional(seededLines, optionalEnvKeys(manifest)));
      // The one warn line, only when THIS run left the box unpinned: or, when
      // it pinned a commit that is not :latest's, the line saying which and why.
      const tagNote = !ops.some((op) => op.key === "TAG")
        ? ""
        : !installTag.pinned && installTag.why !== null
          ? `; ${unpinnedWarning(manifest, installTag.why)}`
          : installTag.notice
            ? `; warning: ${manifest.title} pinned TAG=${installTag.tag}: ${installTag.notice}`
            : "";

      const existingStack = facts.envValues.STACK_NAME?.trim();
      const stackNote =
        existingStack && existingStack !== manifest.stack.name
          ? `; note: .env pins STACK_NAME=${existingStack}, not the manifest's ${manifest.stack.name}; left as-is (run \`foxden status --full\`)`
          : "";

      if (previous !== null && next === previous) {
        return { changed: false, note: `.env already matches these answers; nothing rewritten${stackNote}` };
      }
      await ctx.write(envPath, next, ENV_MODE);
      return {
        changed: true,
        note: `${previous === null ? "written" : "updated"} (mode 0600)${stackNote}${tagNote}`,
      };
    },
  });

  // --- T9(c). Calendar-sync cron (.env.prod.example:130-137) ---------------
  // The documented line puts the secret in curl's argv, readable in `ps`; a
  // 0600 curl config (`curl -K`) keeps it in a root-only file (§4.5).
  const curlConfig = `${installDir}/${CALENDAR_SYNC_CONF}`;
  if (isRecall)
  steps.push({
    id: "calendar-cron",
    title: "Install the calendar-sync cron",
    mutating: !facts.cronMarkersPresent.includes("calendar-sync"),
    preview: [
      `write ${curlConfig} (mode 0600) carrying CRON_SECRET`,
      "install the per-minute calendar-sync cron (if absent)",
    ],
    async execute(ctx) {
      // Read back from the .env just written, so the two cannot disagree.
      const fromEnv = readEnvValues((await ctx.read(envPath)) ?? "").get("CRON_SECRET") ?? "";
      const secret = fromEnv === "" ? secrets.CRON_SECRET ?? "" : fromEnv;
      await ctx.write(
        curlConfig,
        [
          "# foxden init: calendar-sync tick (app/api/cron/calendar-sync).",
          "# CRON_SECRET lives here, not in the cron line: a header on curl's",
          "# argv is readable by any local user in `ps`.",
          // Loopback, past the edge: the public address sits behind the Basic-Auth gate (standalone Caddy or the
          // shared edge), which answered this job 401 every minute. The app publishes 127.0.0.1:3000 in both
          // layouts, and the job authenticates with its own cron secret.
          `url = "${calendarSyncUrl(manifest)}"`,
          'request = "POST"',
          `header = "X-Cron-Secret: ${secret}"`,
          "silent",
          "show-error",
          "fail",
          "",
        ].join("\n"),
        0o600,
      );
      return installCron(ctx, "calendar-sync", [
        "# Arctic calendar auto-join tick (foxden init).",
        `* * * * * curl -K ${curlConfig} >> /var/log/cron-calendar.log 2>&1`,
      ]);
    },
  });

  // --- 9. Registry login (install.sh:335-340) ------------------------------
  // The pair is optional: public images pull without one, so a blank half
  // means no login (the transcript, which answers both, still has it).
  if (answers.registryUsername && answers.registryToken) steps.push({
    id: "registry-login",
    title: "Sign in to the image registry",
    mutating: true,
    preview: ["docker login ghcr.io --password-stdin (the token never enters argv)"],
    async execute(ctx) {
      const res = await ctx.mutate(
        ["docker", "login", "ghcr.io", "-u", answers.registryUsername ?? "", "--password-stdin"],
        { stdin: answers.registryToken ?? "" },
      );
      if (res.code !== 0) {
        throw new Error(
          "foxden install: the registry rejected those credentials.\n" +
            "The token needs the read:packages scope and must be authorised for the\n" +
            "Codefox-Technologies organisation. Ask Codefox to re-issue it, then run\n" +
            "`foxden install` again.",
        );
      }
      return { changed: true };
    },
  });

  // --- The box's one Postgres: the server first (once per box, however many products), then this product's database
  // on it. After the registry login, since the server's image may be a private one; before the pull, because the migrate
  // one-shot and the app reach the database only there.
  if (onBox) {
    steps.push({
      id: "box-postgres",
      title: `Start the shared Postgres (${BOX_CONTAINER})`,
      mutating: true,
      preview: [
        `write ${boxServerFiles().map((f) => f.name).join(", ")} into ${BOX_SRC_DIR} (from this binary)`,
        `bash ${BOX_SCRIPT} up, unless ${BOX_CONTAINER} already runs healthy`,
      ],
      async execute(ctx) {
        await ctx.mkdir(BOX_SRC_DIR);
        let wrote = false;
        for (const file of boxServerFiles()) {
          const there = await ctx.read(`${BOX_SRC_DIR}/${file.name}`);
          if (there === file.content) continue;
          await ctx.write(`${BOX_SRC_DIR}/${file.name}`, file.content, file.mode);
          wrote = true;
        }
        const health = await ctx.probe(["docker", "inspect", "--format", "{{.State.Health.Status}}", BOX_CONTAINER]);
        if (health.code === 0 && health.stdout.trim() === "healthy") {
          return { changed: wrote, note: `${BOX_CONTAINER} already runs healthy; left as it is` };
        }
        await dockerMust(
          ctx,
          ["bash", BOX_SCRIPT, "up"],
          `the shared Postgres (${BOX_DIR}) did not start`,
          `foxden install   again once what it said above is fixed; ${BOX_DIR}/.env holds the server's own password, which no app ever sees`,
        );
        return { changed: true, note: `${BOX_CONTAINER} started` };
      },
    });
    steps.push({
      id: "box-postgres-provision",
      title: `Give ${manifest.title} its database on ${BOX_CONTAINER}`,
      mutating: true,
      preview: [`bash ${BOX_SCRIPT} provision ${boxSpec.tenant} --install-dir ${installDir}: its login, database ${boxSpec.database} and its own network (safe to repeat)`],
      async execute(ctx) {
        await dockerMust(
          ctx,
          ["bash", BOX_SCRIPT, "provision", boxSpec.tenant, "--install-dir", installDir],
          `the server's Postgres could not give ${manifest.title} its database`,
          `foxden install   again once what it said above is fixed (provisioning is safe to repeat)`,
        );
        return { changed: true };
      },
    });
  }

  // --- 10. Pull and bring up (install.sh:345-346) --------------------------
  // `--progress plain` is the transcript's twelfth recorded deviation (UX plan
  // §10 D-C): install.sh lets Compose pick its renderer, which on a pipe is
  // nothing at all, and the pull: the longest wait in the product, was the
  // least drawn. The plain lines are parsed into the ladder's bar
  // (pull-progress.ts); they are the box's bytes, so they cross the escape
  // filter before anything reads them. The flag is Compose's GLOBAL one,
  // before the subcommand: `pull --progress` was removed in Compose v5
  // ("unknown flag: --progress" on a fresh Ubuntu 24.04 box), and the global
  // form has been accepted since v2.19, which the fleet's 2.40 predates by a year.
  const base = composeArgv("pull");
  const pullArgv = ["docker", "compose", "--progress", "plain", ...base.slice(2)];
  steps.push({
    id: "compose-pull",
    title: "Pull the images",
    mutating: true,
    preview: [pullArgv.join(" ")],
    async execute(ctx) {
      const parse = pullProgressParser();
      await dockerMust(
        ctx,
        pullArgv,
        "docker could not pull this stack's images",
        "foxden status --full   whether the registry login and this server's egress are what they should be",
        {
          env: composeEnvironment,
          onOutput: (chunk) => {
            const p = parse(chunk);
            if (p) ctx.progress?.(p);
          },
        },
      );
      return { changed: true };
    },
  });

  // --- Migrations (Phase 2), in the deploy composes' order: `run --rm
  // <migrate>` waits on `service_healthy`, migrates, then `up -d` starts app.
  if (manifest.migrate) {
    const migrateService = manifest.migrate.service;
    steps.push({
      id: "db-migrate",
      title: "Run database migrations",
      mutating: true,
      preview: [composeArgv("run", "--rm", migrateService).join(" ")],
      async execute(ctx) {
        await dockerMust(
          ctx,
          composeArgv("run", "--rm", migrateService),
          `the ${migrateService} one-shot did not apply the database migrations`,
          `foxden install   again once what docker said above is fixed (the one-shot removes its container, so there is no log to read)`,
          { env: composeEnvironment },
        );
        return { changed: true };
      },
    });
  }

  steps.push({
    id: "compose-up",
    title: "Start the stack",
    mutating: true,
    preview: [composeArgv("up", "-d", "--remove-orphans").join(" ")],
    async execute(ctx) {
      await dockerMust(
        ctx,
        composeArgv("up", "-d", "--remove-orphans"),
        "docker could not start this stack",
        "foxden status --full   what on this server is stopping the containers coming up",
        { env: composeEnvironment },
      );
      return { changed: true };
    },
  });

  steps.push({
    id: "health-gate",
    title: "Wait for the stack to report healthy",
    mutating: false,
    preview: [
      `poll ${manifest.health.url} until ok ${HEALTH_CONSECUTIVE_OK}× in a row ` +
        `(up to ${(HEALTH_ATTEMPTS * HEALTH_INTERVAL_MS) / 1000}s)`,
    ],
    async execute(ctx) {
      const budgetSec = (HEALTH_ATTEMPTS * HEALTH_INTERVAL_MS) / 1000;
      // The budget is counted in attempts, not wall time: the clock is the sleeps
      // taken, so HEALTH_ATTEMPTS probes with a pause between each, as before.
      let sleptMs = 0;
      const health = await waitHealthy(ctx.fetchImpl, manifest.health.url, manifest.health.versionField, {
        // A miss (refused, slow, not JSON, `ok` not true) RESETS the streak: the
        // point is N in a row, not N in total.
        consecutive: HEALTH_CONSECUTIVE_OK,
        intervalMs: HEALTH_INTERVAL_MS,
        timeoutMs: (HEALTH_ATTEMPTS - 1) * HEALTH_INTERVAL_MS,
        fetchTimeoutMs: HEALTH_FETCH_TIMEOUT_MS,
        sleep: async (ms) => {
          await ctx.sleep(ms);
          sleptMs += ms;
        },
        now: () => sleptMs,
        onAttempt: (attempt) => {
          // The bar counts the budget DOWN (UX plan §4.1).
          const elapsedSec = ((attempt - 1) * HEALTH_INTERVAL_MS) / 1000;
          ctx.progress?.({
            label: `waiting for health · attempt ${attempt}/${HEALTH_ATTEMPTS} · ${budgetSec - elapsedSec}s left`,
            done: elapsedSec,
            total: budgetSec,
            unit: "count",
          });
        },
      });
      if (health.healthy) {
        // REPORTED, never COMPARED: an unresolved box runs `latest`, which no
        // health body reports: so this stays a liveness check.
        return { changed: false, note: `healthy ${HEALTH_CONSECUTIVE_OK}× in a row (version ${health.version ?? "unknown"})` };
      }
      throw new Error(
        `foxden install: the stack did not report healthy at ${manifest.health.url} ` +
          `${HEALTH_CONSECUTIVE_OK}× in a row within ${(HEALTH_ATTEMPTS * HEALTH_INTERVAL_MS) / 1000}s.\n` +
          "The containers are up. Inspect them with `foxden status` and `foxden logs app`.",
      );
    },
  });

  // --- The box's one updater: after the product is up and healthy, it gets its row (and the box its overlay), and the
  // updater starts or moves to this build. One container serves every product here, so a re-run on a box that already
  // has it recreates it only when a file compose reads changed, and never while any product's update is running.
  if (manifest.updater) {
    const appId = manifest.updater.appId;
    steps.push({
      id: "box-updater",
      title: `Start the updater (${BOX_UPDATER_CONTAINER})`,
      mutating: true,
      preview: [
        `write compose.yml, .env, apps.compose.yml and apps/${appId}.env (${manifest.title}'s row) into ${BOX_UPDATER_DIR}, from this binary`,
        `${boxUpdaterUpArgv(false).join(" ")}, unless ${BOX_UPDATER_CONTAINER} already runs on what is written`,
      ],
      async execute(ctx) {
        const fs: BoxFs = {
          readFile: async (target) => (await ctx.read(target)) ?? "",
          exists: (target) => ctx.exists(target),
          writeFileAtomic: (target, content, mode) => ctx.write(target, content as string, mode),
          mkdir: (target) => ctx.mkdir(target),
        };
        const reader: CommandRunner = { run: (argv, opts) => ctx.probe(argv, opts) };
        const env = readEnvValues((await ctx.read(`${installDir}/.env`)) ?? "");
        const pinned = (env.get("TAG") ?? "").trim();
        const plan = await planBoxUpdater({
          fs, manifest, installDir, registry: pullPair(manifest, env).registry, tag: TAG_PATTERN.test(pinned) ? pinned : null,
        });
        const running = await ctx.probe(["docker", "ps", "--filter", `name=^${BOX_UPDATER_CONTAINER}$`, "--format", "{{.Names}}"]);
        const up = running.code === 0 && running.stdout.split("\n").some((l) => l.trim() === BOX_UPDATER_CONTAINER);
        const force = planRecreates(plan);
        if (up && !planWrites(plan)) return { changed: false, note: `${BOX_UPDATER_CONTAINER} already runs on what this build writes; left as it is` };
        if (up && force) {
          const busy = await boxBusy(fs, reader, manifest, env);
          if (busy) {
            throw new Error(
              `foxden install: an update of ${busy.appId} is running (${busy.journal.state}), so the updater cannot be recreated for ${manifest.title}'s row.\n` +
                `  → foxden update ${manifest.word}   once \`foxden status\` shows it finished; ${manifest.title} itself is up`,
            );
          }
        }
        await applyBoxUpdater(fs, plan);
        if (!up || force) {
          await dockerMust(
            ctx,
            boxUpdaterUpArgv(up && force),
            `the updater (${BOX_UPDATER_DIR}) did not start`,
            `foxden update ${manifest.word}   once what it said above is fixed; ${manifest.title} itself is up`,
          );
        }
        const secret = (env.get(manifest.updater!.secretEnv) ?? "").trim();
        if (secret !== "") {
          const answered = await waitForUpdater(reader, appId, secret, 2000, () => true, ctx.sleep);
          if (!answered) {
            throw new Error(
              `foxden install: the updater started but did not answer for ${manifest.title}.\n` +
                "  → foxden logs updater   says why; the app itself is up",
            );
          }
        }
        return { changed: true, note: `${BOX_UPDATER_CONTAINER} runs ${plan.image.split("/").slice(1).join("/")}` };
      },
    });
  }

  return {
    steps,
    composeFiles,
    overlayId: overlay?.id ?? null,
    generatedKeys: Object.keys(secrets),
    newSecretKeys: freshEnv ? Object.keys(secrets) : Object.keys(secrets).filter((key) => isUnset(facts.envValues[key])),
  };
}

// Phase 2: multi-product plans + the shared Caddy ingress epilogue

/** Where the foxden-owned shared ingress stack lives on the box. */
export const INGRESS_DIR = "/opt/foxden/ingress";

/** The public host one product serves: shared-ingress on its subdomain under
 * the answered base domain; self-ingress (Arctic) owns that host outright. */
export function productHost(manifest: Manifest, baseDomain: string): string {
  return manifest.ingress.mode === "shared" ? `${manifest.ingress.subdomain}.${baseDomain}` : baseDomain;
}

/** The shared ingress compose file. `network_mode: host` is what works on
 * stock Docker Engine: a bridge network's `host-gateway` resolves to the
 * bridge gateway IP, not the loopback the products publish on. */
export function ingressComposeYaml(): string {
  return [
    "# foxden shared ingress: one Caddy in front of every shared-ingress product.",
    "# Written by `foxden init`; edit the Caddyfile next to it, then",
    "# `docker compose -f docker-compose.yml restart caddy` to apply.",
    "services:",
    "  caddy:",
    // By digest: the TLS edge (src/stack/images.ts).
    `    image: ${CADDY_IMAGE}`,
    "    restart: unless-stopped",
    "    # Host networking, deliberately: the products publish on",
    "    # 127.0.0.1:<port> only, and a host-network Caddy reaches those",
    "    # loopback ports directly while binding 80/443 itself. This works on",
    "    # stock docker (Linux); a bridge network + host-gateway would not,",
    "    # because host-gateway is the bridge gateway IP, not loopback.",
    "    network_mode: host",
    "    volumes:",
    "      - ./Caddyfile:/etc/caddy/Caddyfile:ro",
    "      - caddy-data:/data",
    "      - caddy-config:/config",
    "volumes:",
    "  caddy-data:",
    "  caddy-config:",
    "",
  ].join("\n");
}

/** The manifest → Caddy site mapping, shared by the epilogue and its tests. A product that takes unknown hosts
 * (`ingress.onDemand`) gets its catch-all only with the ask's key its `.env` holds (`env`), or one a run passes in. */
export function ingressSiteFor(manifest: Manifest, baseDomain: string, env?: ReadonlyMap<string, string>, newKey?: string): IngressSite {
  const onDemand = manifest.ingress.mode === "shared" ? manifest.ingress.onDemand : undefined;
  const held = onDemand ? effectiveValue(env?.get(onDemand.keyEnv) ?? "").trim() : "";
  const key = onDemand ? (ON_DEMAND_KEY.test(held) ? held : newKey) : undefined;
  return {
    host: productHost(manifest, baseDomain),
    upstreamPort: manifest.ingress.mode === "shared" ? manifest.ingress.upstreamPort : 0,
    ...(manifest.ingress.mode === "shared" && manifest.ingress.routes ? { routes: manifest.ingress.routes } : {}),
    ...(onDemand && key ? { onDemand: { ask: onDemand.ask, key } } : {}),
  };
}

// Which port sshd is on, before `ufw --force enable` (audit 20.F5)

/** The environment sshd set in the session it opened; injectable for tests. */
export type SshEnv = Record<string, string | undefined>;

/** The port THIS session reached the box on. `SSH_CONNECTION` is `<client ip>
 * <client port> <server ip> <server port>`; `SSH_CLIENT` the older three. */
export function sshPortFromEnv(env: SshEnv): number | null {
  const port = (value: string | undefined, index: number): number | null => {
    const fields = (value ?? "").trim().split(/\s+/);
    if (fields.length <= index) return null;
    const n = Number(fields[index]);
    return Number.isInteger(n) && n > 0 && n < 65536 ? n : null;
  };
  return port(env.SSH_CONNECTION, 3) ?? port(env.SSH_CLIENT, 2);
}

/** Does closing 22 close the door behind us? Not "is there an sshd". */
export function isSshSession(env: SshEnv): boolean {
  return ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"].some((k) => (env[k] ?? "").trim() !== "");
}

/** Every `Port` line of `sshd -T`: this session could be on any one. */
export function parseSshdPorts(text: string): number[] {
  const ports: number[] = [];
  for (const line of text.split("\n")) {
    const m = line.trim().match(/^port\s+(\d{1,5})$/i);
    if (!m) continue;
    const n = Number(m[1]);
    if (Number.isInteger(n) && n > 0 && n < 65536 && !ports.includes(n)) ports.push(n);
  }
  return ports;
}

/** The SSH ports `ufw --force enable` must leave open: or a refusal. ufw's
 * `OpenSSH` profile is 22/tcp only, so a box with sshd on 2222 locked the
 * operator out, unrecoverable without a console (20.F5). sshd's environment,
 * else `sshd -T`, else refuse when this session is over SSH. */
export async function resolveSshPorts(ctx: ExecContext, declared: number | null, env: SshEnv): Promise<number[]> {
  if (declared !== null) return [declared];
  const fromEnv = sshPortFromEnv(env);
  if (fromEnv !== null) return [fromEnv];
  // A box with no sshd answers non-zero: the "not over SSH" case, not an error.
  const dumped = await ctx.probe(["sshd", "-T"]).catch(() => ({ code: 1, stdout: "", stderr: "" }) as RunResult);
  const ports = dumped.code === 0 ? parseSshdPorts(dumped.stdout) : [];
  if (ports.length > 0) return ports;
  if (isSshSession(env)) {
    throw new Error(
      "foxden install: refusing to enable the firewall; this session is over SSH and nothing on this server\n" +
        "says which port sshd listens on.\n" +
        "  ufw's OpenSSH profile opens 22/tcp only. If sshd is on another port, `ufw --force enable`\n" +
        "  closes the door on this very session, and getting back in needs console access.\n" +
        "  → ufw allow <your sshd port>/tcp   then `foxden install` again\n" +
        "  → or install from your laptop with `foxden install --host <server>:<port>`, which tells foxden the port",
    );
  }
  return [];
}

/** The firewall argv sequence. `ufw --force reset` is NOT in it by default:
 * reset deletes every rule on the box, including an operator's own, and `ufw
 * allow` is idempotent. `--reset-firewall` opts back into install.sh's way. */
export function firewallArgvs(
  allows: readonly string[],
  reset: boolean,
  sshPort: number | readonly number[] | null = null,
): string[][] {
  const sshPorts = sshPort === null ? [] : typeof sshPort === "number" ? [sshPort] : [...sshPort];
  return [
    ...(reset ? [["ufw", "--force", "reset"]] : []),
    ["ufw", "default", "deny", "incoming"],
    ["ufw", "default", "allow", "outgoing"],
    ["ufw", "allow", "OpenSSH"],
    // A reset wipes the rule that let this session in; OpenSSH covers only 22.
    ...sshPorts.filter((p) => p !== 22).map((p) => ["ufw", "allow", `${p}/tcp`]),
    ...allows.map((allow) => ["ufw", "allow", allow]),
    ["ufw", "--force", "enable"],
  ];
}

/** The review lines for that sequence, from the same inputs. */
function firewallPreview(allows: readonly string[], reset: boolean): string[] {
  return [
    "apt-get install ufw first, if this server has none",
    reset
      ? "ufw reset (--reset-firewall: every existing rule on this server is deleted)"
      : "existing rules are left alone (pass --reset-firewall to wipe them first)",
    "default deny incoming / allow outgoing",
    `allow OpenSSH${allows.length > 0 ? `, ${allows.join(", ")}` : ""}`,
    "ufw enable",
  ];
}

/** ONE firewall step for the box (install.sh:192-198, generalised): the union
 * of every manifest's ports plus 80/443 where the shared ingress is, run FIRST
 *: a per-product reset would close 80/443 on a live box mid-install. */
export function buildFirewallStep(
  manifests: readonly Manifest[],
  openHttp: boolean,
  reset = false,
  sshPort: number | null,
  env: SshEnv,
): PlanStep {
  const ports = [...new Set(manifests.flatMap((m) => m.ports))].sort((a, b) => a - b);
  const allows = [...ports.map((p) => `${p}/tcp`), ...(openHttp ? ["80/tcp", "443/tcp"] : [])];
  return firewallStep("Configure the firewall (ufw), once for the whole server", allows, reset, sshPort, env);
}

function firewallStep(title: string, allows: readonly string[], reset: boolean, sshPort: number | null, env: SshEnv): PlanStep {
  return {
    id: "firewall",
    title,
    mutating: true,
    preview: firewallPreview(allows, reset),
    async execute(ctx) {
      // First, because it may refuse: nothing touches the box before it has.
      const sshPorts = await resolveSshPorts(ctx, sshPort, env);
      // The box-wide firewall runs before any product's OS packages, and a box
      // that ships without ufw (Debian, a minimal Ubuntu image) stopped every
      // install at its first step: `ufw: command not found`.
      if ((await ctx.probe(["ufw", "version"])).code !== 0) await aptInstall(ctx, ["ufw"]);
      // `mustMutate`: a refused `ufw allow` read as configured, and the
      // trailing `enable` still ran, closing the box down (20.F2).
      for (const argv of firewallArgvs(allows, reset, sshPorts)) await mustMutate(ctx, argv);
      return { changed: true };
    },
  };
}

/** The shared-ingress epilogue, once per box after every product's plan.
 * `shared` is this selection's shared-ingress manifests UNION those already
 * installed: the Caddyfile is rewritten wholesale. */
export interface IngressOptions {
  tlsMode?: TlsMode;
  /** Arctic shares the edge only after its installed topology is validated. */
  arctic?: { host: string; installDir: string };
}

export function buildIngressSteps(shared: readonly Manifest[], answers: Answers, options: IngressOptions = {}): PlanStep[] {
  const domain = answers.domain ?? "";
  const sites: IngressSite[] = shared.map((m) => ingressSiteFor(m, domain));
  const composePath = `${INGRESS_DIR}/docker-compose.yml`;
  const ingressCompose = composeBaseArgv(INGRESS_DIR, ["docker-compose.yml"]);

  const caddyfilePath = `${INGRESS_DIR}/Caddyfile`;
  const compose = ingressComposeYaml();
  // Check public plan inputs now; read installed origins and Arctic's gate
  // after the product steps have finished writing their configuration.
  ingressCaddyfile(sites, answers.adminEmail ?? "", options.tlsMode);
  if (options.arctic) checkedIngressHost(options.arctic.host);

  // Each shared product's site at the host its installed .env records (a domain move rewrote it), else this run's. A
  // product that takes unknown hosts asks with the key its .env holds; with none yet, a new one, which the product is
  // given only after Caddy is up with it (`ingress:on-demand`).
  const readInstalledSites = async (ctx: ExecContext): Promise<IngressSite[]> => {
    const installedSites: IngressSite[] = [];
    for (const [index, manifest] of shared.entries()) {
      const text = await ctx.read(`${manifest.installDir}/.env`);
      const key = publicOriginKey(manifest);
      const origin = text !== null && key ? readEnvValues(text).get(key) : undefined;
      const onDemand = manifest.ingress.mode === "shared" ? manifest.ingress.onDemand : undefined;
      let asks: Pick<IngressSite, "onDemand"> = {};
      if (onDemand) {
        const fresh = ctx.shared.onDemandKey?.productId === manifest.id ? ctx.shared.onDemandKey.key : hex32();
        const site = ingressSiteFor(manifest, domain, readEnvValues(text ?? ""), fresh);
        if (site.onDemand?.key === fresh) ctx.shared.onDemandKey = { productId: manifest.id, keyEnv: onDemand.keyEnv, key: fresh };
        if (site.onDemand) asks = { onDemand: site.onDemand };
      }
      let host = sites[index]!.host;
      if (origin) {
        let url: URL;
        try { url = new URL(origin); } catch {
          throw new Error(`Shared ingress: ${manifest.title}'s public origin must be a valid HTTPS origin.`);
        }
        if (url.protocol !== "https:" || url.port || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
          throw new Error(`Shared ingress: ${manifest.title}'s public origin must be an HTTPS origin without credentials, a port or a path.`);
        }
        host = checkedIngressHost(url.hostname);
      }
      installedSites.push({ ...sites[index]!, ...asks, host });
    }
    return installedSites;
  };

  return [
    {
      id: "ingress:files",
      title: "Write the shared ingress (Caddy)",
      mutating: true,
      preview: [
        `write ${composePath} (caddy by digest, host network; owns 80/443)`,
        `write ${caddyfilePath}:`,
        "preserve each installed app's recorded HTTPS origin",
        ...(options.tlsMode === "internal" ? ["internal CA: install its root certificate on every client and application trust store; restrict access to the LAN/VPN"] : []),
        ...(options.arctic ? [`  ${options.arctic.host} -> Arctic app and protected assistant console (gate read from installed configuration)`] : []),
        "validate the candidate before changing the active files",
        ...sites.flatMap((site) => [
          `  new-install fallback: ${site.host} → 127.0.0.1:${site.upstreamPort}`,
          ...(site.routes ?? []).map((r) => `  new-install fallback: ${site.host}${r.pathPrefix}* → 127.0.0.1:${r.upstreamPort}`),
        ]),
      ],
      async execute(ctx) {
        const installedSites = await readInstalledSites(ctx);
        if (options.arctic) {
          const text = await ctx.read(`${options.arctic.installDir}/.env`);
          if (text === null) throw new Error("Arctic shared ingress: the installed configuration is required before routing can be written.");
          const values = readEnvValues(text);
          const profiles = (values.get("COMPOSE_PROFILES") ?? "").split(",").map((profile) => profile.trim());
          if (profiles.includes("tls") || profiles.includes("*")) {
            throw new Error("Arctic shared ingress: the installed TLS profile still owns ports 80/443. Complete the proxy migration before adding its shared route.");
          }
          if (values.get("APP_URL") !== `https://${options.arctic.host}`) {
            throw new Error("Arctic shared ingress: the route must match the installed APP_URL.");
          }
          installedSites.push({ host: options.arctic.host, upstreamPort: 3000, arctic: arcticGate(values) });
        }
        // The old addresses a domain move left redirecting stay: this rewrite is wholesale, and a product added later
        // must not make them stop answering.
        const caddyfile = ingressCaddyfile(installedSites, answers.adminEmail ?? "", options.tlsMode, savedRedirects(await ctx.read(caddyfilePath)));
        await dockerMust(ctx,
          ["docker", "run", "--rm", "--network", "none", "-i", CADDY_IMAGE, "caddy", "validate", "--config", "-", "--adapter", "caddyfile"],
          "the proposed ingress configuration was rejected; the current configuration was preserved",
          "foxden status --full   check the installed origins and ingress configuration", { stdin: caddyfile });
        await ctx.mkdir(INGRESS_DIR);
        const a = await writeIfDifferent(ctx, composePath, compose, undefined, "compose file already current");
        const b = await writeIfDifferent(ctx, caddyfilePath, caddyfile, 0o600, "Caddyfile already current");
        ctx.shared.ingressChanged = a.changed || b.changed;
        return { changed: a.changed || b.changed, note: a.changed || b.changed ? undefined : "ingress already current" };
      },
    },
    {
      id: "ingress:up",
      title: "Start the shared ingress",
      mutating: true,
      preview: [
        `docker compose --project-directory ${INGRESS_DIR} -f ${composePath} up -d`,
        "restart caddy if it was already running and the Caddyfile changed (a bind mount's content is not in compose's config hash, so `up -d` alone never reloads it)",
      ],
      async execute(ctx) {
        // `up -d` on an unchanged config is a no-op: caddy keeps the OLD Caddyfile.
        const ps = await ctx.probe([...ingressCompose, "ps", "-q", "caddy"]);
        const wasRunning = ps.code === 0 && ps.stdout.trim() !== "";
        await dockerMust(
          ctx,
          [...ingressCompose, "up", "-d"],
          "docker could not start the shared ingress (Caddy owns 80/443 for every app on this server)",
          "foxden status --full   whether something else on this server already holds 80 or 443",
        );
        // `!== false`, not `=== true`: a --resume that skipped the files step
        // cannot know, and a redundant restart beats serving the wrong sites.
        if (wasRunning && ctx.shared.ingressChanged !== false) {
          await dockerMust(
            ctx,
            [...ingressCompose, "restart", "caddy"],
            "caddy did not restart, so it is still serving the previous Caddyfile",
            `docker compose --project-directory ${INGRESS_DIR} logs caddy   what caddy rejected in the new config`,
          );
          return { changed: true, note: "caddy restarted to load the updated Caddyfile" };
        }
        return { changed: true };
      },
    },
    ...(options.tlsMode === "internal" ? [trustStep()] : []),
    ...(shared.some((m) => m.ingress.mode === "shared" && m.ingress.onDemand) ? [onDemandStep()] : []),
  ];

  // The product that takes unknown hosts gets the ask's key only now, with Caddy up and carrying it: the key is what
  // turns the feature on there, so a front door that did not take it leaves the product saying it cannot yet.
  function onDemandStep(): PlanStep {
    return {
      id: "ingress:on-demand",
      title: "Let the app that takes unknown hosts answer Caddy's ask",
      mutating: true,
      preview: ["write the ask's key into that app's .env once Caddy carries it, and recreate it so it reads it (down for a moment)"],
      async execute(ctx) {
        const made = ctx.shared.onDemandKey;
        const manifest = made ? shared.find((m) => m.id === made.productId) : undefined;
        if (!made || !manifest) return { changed: false, note: "the app already holds the key Caddy asks with" };
        const envPath = `${manifest.installDir}/.env`;
        const text = await ctx.read(envPath);
        if (text === null) return { changed: false, note: `${envPath} is gone; no key written` };
        if (effectiveValue(readEnvValues(text).get(made.keyEnv) ?? "") === made.key) return { changed: false, note: "already holds the key" };
        const next = serializeEnv(applySeedOps(parseEnv(text), [{ key: made.keyEnv, value: made.key }]));
        await ctx.write(envPath, next, ENV_MODE);
        const files = readEnvValues(next).get("COMPOSE_FILE")?.split(":").filter(Boolean) ?? [...manifest.stack.composeFiles];
        await dockerMust(
          ctx,
          [...composeBaseArgv(manifest.installDir, files), "up", "-d"],
          `docker could not recreate ${manifest.title} with the key Caddy asks with`,
          `foxden logs ${manifest.word}   what it said`,
        );
        return { changed: true, note: `${manifest.title} answers Caddy's ask now` };
      },
    };
  }

  // Internal TLS: every app calls the others through Caddy's private CA, so each one must trust its root
  // (`stack/internal-trust.ts`). Merged into for every shared app on each run, so an app added later is a host the
  // earlier ones can reach too and nothing the file held is lost; an app whose file changed is recreated to read it.
  function trustStep(): PlanStep {
    return {
      id: "ingress:trust",
      title: "Make the apps trust the internal certificate authority",
      mutating: true,
      preview: [
        `copy Caddy's root certificate to ${INTERNAL_ROOT_PATH}`,
        `write each app's ${OPERATOR_OVERRIDE}: that root for Node, and each app's host mapped to this server (an override you wrote yourself is left alone)`,
        "recreate each app whose file changed",
      ],
      async execute(ctx) {
        let root = "";
        // Caddy makes its root on its first start: give it a moment.
        for (let attempt = 0; attempt < 15 && !root.includes("BEGIN CERTIFICATE"); attempt++) {
          if (attempt > 0) await ctx.sleep(2000);
          const res = await ctx.probe([...ingressCompose, "exec", "-T", "caddy", "cat", CADDY_ROOT_PATH]);
          root = res.code === 0 ? res.stdout : "";
        }
        if (!root.includes("BEGIN CERTIFICATE")) {
          throw new Error(`Caddy has no internal root certificate at ${CADDY_ROOT_PATH} yet, so the apps cannot be told to trust it.\n  → foxden install   again once \`foxden logs caddy\` shows the ingress serving`);
        }
        await ctx.mkdir(INTERNAL_ROOT_PATH.slice(0, INTERNAL_ROOT_PATH.lastIndexOf("/")));
        const rootChanged = (await writeIfDifferent(ctx, INTERNAL_ROOT_PATH, root, 0o644, "")).changed;
        const hosts = [...(await readInstalledSites(ctx)).map((s) => s.host), ...(options.arctic ? [options.arctic.host] : [])];
        const notes: string[] = [];
        let changed = rootChanged;
        for (const manifest of shared) {
          const envText = await ctx.read(`${manifest.installDir}/.env`);
          if (envText === null) continue;
          const values = readEnvValues(envText);
          const files = values.get("COMPOSE_FILE")?.split(":").filter(Boolean) ?? [...manifest.stack.composeFiles];
          const services = trustServices((await ctx.read(`${manifest.installDir}/${manifest.stack.composeFiles[0]}`)) ?? "");
          const running = activeTrustServices(services, values.get("COMPOSE_PROFILES") ?? "");
          const target = `${manifest.installDir}/${OPERATOR_OVERRIDE}`;
          const held = await ctx.read(target);
          if (held !== null && !held.startsWith(TRUST_MARKER)) {
            notes.push(`${manifest.title}: ${OPERATOR_OVERRIDE} is yours, left alone; it must mount ${INTERNAL_ROOT_PATH} and set NODE_EXTRA_CA_CERTS`);
            continue;
          }
          const wrote = (await writeIfDifferent(ctx, target, mergeTrustOverride(held, services, hosts), 0o644, "")).changed;
          if (!wrote && !rootChanged) continue;
          changed = true;
          await dockerMust(
            ctx,
            [...composeBaseArgv(manifest.installDir, [...files.filter((f) => f !== OPERATOR_OVERRIDE), OPERATOR_OVERRIDE]), "up", "-d", ...(rootChanged ? ["--force-recreate"] : []), ...running],
            `docker could not recreate ${manifest.title} with the internal root certificate`,
            `foxden restart ${manifest.word}   once what docker said above is fixed`,
            { env: composeEnv(values) },
          );
        }
        return { changed, ...(notes.length > 0 ? { note: notes.join("; ") } : changed ? {} : { note: "every app already trusts the internal root" }) };
      },
    };
  }
}

export interface ProductPlanInput {
  manifest: Manifest;
  facts: InitFacts;
  options: PlanOptions;
}

interface ProductPlan {
  id: string;
  name: string;
  installDir: string;
  /** The public URL this product will serve. */
  url: string;
  plan: Plan;
  /** The only key to this product's backups (`passphraseFileFor`). */
  backupPassphraseFile: string;
}

export interface MultiPlanOptions {
  tlsMode?: TlsMode;
  /** The domain the apps already on the box file the company under. */
  company?: string;
  /** Measured resources for the whole combined installation. */
  box?: BoxResources;
  /** An unselected Arctic whose shared route and capacity must survive. */
  installedArctic?: { manifest: Manifest; envValues: Record<string, string> };
  /** Shared-ingress products already on the box and NOT in this selection:
   * their Caddy sites must survive the rewrite. */
  installedShared?: readonly Manifest[];
  /** The shared ingress already runs here, so 80/443 stays open. */
  ingressInstalled?: boolean;
}

export interface MultiPlan {
  products: ProductPlan[];
  /** The ONE ufw configuration for the box, run FIRST so a re-run never closes
   * 80/443 mid-install (each product's own firewall step is stripped). */
  firewallStep: PlanStep;
  /** Present when any selected product uses the shared ingress. */
  ingressSteps: PlanStep[] | null;
  /** The products already on the box, told about the ones this run adds (`siblingSuiteStep`), after them. */
  siblingSteps: PlanStep[];
}

/** The links this product shares with the others in this run, as review lines (key names, never values). */
function linkPreview(manifest: Manifest, peers: PlanOptions["linkPeers"]): string[] {
  const here = LINKS.filter((l) => peers && (l.from === manifest.id || l.to === manifest.id) && peers[l.from] && peers[l.to]);
  return here.length === 0 ? [] : [
    `wire ${here.map((l) => l.id).join(", ")} from the server key (${BOX_KEY_PATH}); a value you set by hand is kept`,
  ];
}

/**
 * Admin's Resend answer (the sender and the key `init` asks for Admin's sign-in mail), handed to this product exactly
 * as `foxden settings email` would write it (`emailOps`), so the hand-over does not ask for the two again. Only a product
 * that sends nothing yet takes it: one holding a key of its own, or switched to SMTP, keeps what it has. Admin itself
 * already holds the key from its own rows, so it is never written twice.
 */
function mailOpsFor(manifest: Manifest, env: Record<string, string>, answers: Answers): SeedOp[] {
  const from = answers.resendFromEmail?.trim();
  const key = answers.resendApiKey?.trim();
  const email = manifest.email;
  if (!from || !key || email?.resendApiKeyEnv === undefined) return [];
  const holds = (k: string | undefined) => (k === undefined ? "" : effectiveValue(env[k] ?? "").trim());
  if (holds(email.resendApiKeyEnv) !== "" || holds(email.backendEnv) === "smtp") return [];
  const installed = { manifest, env: new Map(Object.keys(env).map((k) => [k, holds(k)])) };
  return emailOps([installed], from, key).get(manifest.id) ?? [];
}

/**
 * A web-push (VAPID) key pair for a product whose contract names one (Fennec), minted here like every other secret:
 * no box had one, so push was off on every fresh install. The pair web-push reads, base64url without padding: the
 * P-256 public key as its 65-byte uncompressed point, the private key as its 32-byte scalar. The subject is the
 * installer's mailbox. Only while both keys are blank: a pair already there is what every subscription was made with.
 */
function vapidOpsFor(
  manifest: Manifest,
  env: Record<string, string>,
  adminEmail: string | undefined,
  pair: { publicKey: string; privateKey: string } = vapidPair(),
): SeedOp[] {
  const keys = new Set([...manifest.env.map((r) => r.key), ...manifest.unmanaged]);
  if (!keys.has("VAPID_PUBLIC_KEY") || !keys.has("VAPID_PRIVATE_KEY")) return [];
  const blank = (k: string) => effectiveValue(env[k] ?? "").trim() === "";
  if (!blank("VAPID_PUBLIC_KEY") || !blank("VAPID_PRIVATE_KEY")) return [];
  const ops: SeedOp[] = [
    { key: "VAPID_PUBLIC_KEY", value: pair.publicKey },
    { key: "VAPID_PRIVATE_KEY", value: pair.privateKey },
  ];
  if (keys.has("VAPID_SUBJECT") && blank("VAPID_SUBJECT") && adminEmail?.trim()) ops.push({ key: "VAPID_SUBJECT", value: `mailto:${adminEmail.trim()}` });
  return ops;
}

/** A fresh P-256 pair as web-push reads it: the uncompressed public point and the private scalar, base64url. */
function vapidPair(): { publicKey: string; privateKey: string } {
  const jwk = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]);
  return { publicKey: point.toString("base64url"), privateKey: jwk.d! };
}

/** This product's half of each link it shares with a product in this run, for `seedOpsFor`'s caller to append. */
async function linkOpsFor(
  ctx: ExecContext,
  manifest: Manifest,
  current: Record<string, string>,
  peers: PlanOptions["linkPeers"],
  boxKeyPath?: string,
): Promise<SeedOp[]> {
  // A receiver whose end works with no sender (Fennec's website webhook) gets it now, blank only, the derived value,
  // so a sender added later is wired to it rather than refused as a hand-set end.
  const alone = LINKS.filter((l) => l.receiverAlone && l.to === manifest.id && !peers?.[l.from] && effectiveValue(current[l.keys[l.to]!] ?? "").trim() === "");
  const paired = Boolean(peers) && inAnyLink(manifest.id) && linkPreview(manifest, peers).length > 0;
  if (!paired && alone.length === 0) return [];
  const { key } = await ensureBoxKey(ctx, boxKeyPath);
  const aloneOps = alone.map((l) => ({ key: l.keys[l.to]!, value: deriveLinkSecret(key, l) }));
  if (!paired || !peers) return aloneOps;
  const products: LinkProduct[] = [];
  for (const [id, peer] of Object.entries(peers)) {
    const env = id === manifest.id
      ? current
      : Object.fromEntries([...readEnvValues((await ctx.read(`${peer.installDir}/.env`)) ?? "")]);
    products.push({
      id,
      env: Object.fromEntries(Object.entries(env).map(([k, v]) => [k, effectiveValue(v)])),
      origin: peer.origin,
    });
  }
  return [...(planLinks(key, products).ops.get(manifest.id) ?? []), ...aloneOps];
}

/**
 * What a product is told about the others in this run, so its switcher and its links can draw: `CODEFOX_SUITE` and
 * each peer's origin. Addresses only. Every feature behind one also needs a secret, a key or a person's switch, and
 * the two that this run's own link secrets complete are named at their gates (Fennec's `capeLink`, `corsacFiles`).
 *
 * Admin's origin stays `pairingFor`'s: it is the one origin that acts alone (Cape and Pampas refuse to boot on it
 * without the feed secret, and Arctic reads it as a managed box). A value set by hand is kept; the list only grows.
 */
export function suiteOps(
  self: string,
  current: Record<string, string>,
  peers: PlanOptions["linkPeers"],
  installed: readonly string[] = [],
): SeedOp[] {
  if (!peers || Object.keys(peers).length < 2) return [];
  const held = (configured(current.CODEFOX_SUITE) ?? "").split(",").map((id) => id.trim()).filter(Boolean);
  const ops: SeedOp[] = [{ key: "CODEFOX_SUITE", value: [...new Set([...held, ...Object.keys(peers), ...installed])].join(",") }];
  for (const app of SUITE_APPS) {
    const peer = peers[app.id];
    if (peer && app.id !== self && app.id !== "management" && isUnset(current[app.originEnvVar])) {
      ops.push({ key: app.originEnvVar, value: peer.origin });
    }
  }
  return ops;
}

/** Each installed product's address as its own `.env` holds it, keyed by id: the origin it serves, never a guess. */
async function ownOrigins(ctx: ExecContext, siblings: readonly Manifest[]): Promise<Record<string, { installDir: string; origin: string }>> {
  const out: Record<string, { installDir: string; origin: string }> = {};
  for (const m of siblings) {
    const key = m.id === "recall" ? "APP_URL" : publicOriginKey(m);
    const origin = key ? effectiveValue(readEnvValues((await ctx.read(`${m.installDir}/.env`)) ?? "").get(key) ?? "").trim() : "";
    if (origin) out[m.id] = { installDir: m.installDir, origin };
  }
  return out;
}

/**
 * A product already on the box, told about the ones this run adds (soft-launch test: `foxden add` left
 * Fennec without Pampas's and Library's addresses, and its CODEFOX_SUITE without them, while Admin called the pairing
 * Working). The same `suiteOps` as the run's own products, limited to the keys its contract names: the new products
 * join its CODEFOX_SUITE and their origins fill the keys it reads and has not set. When its `.env` changed it is
 * recreated, so it reads them; down for a moment, as `foxden settings sync` does.
 */
function siblingSuiteStep(
  sibling: Manifest,
  peers: Record<string, { installDir: string; origin: string }>,
  installed: readonly string[],
): PlanStep {
  const added = Object.keys(peers).filter((id) => id !== sibling.id);
  const envPath = `${sibling.installDir}/.env`;
  return {
    id: `${sibling.id}:suite`,
    title: `[${sibling.name}] Tell it about the apps added`,
    mutating: true,
    preview: [
      `add ${added.join(", ")} to CODEFOX_SUITE and fill the origins it reads and has not set; a value you set by hand is kept`,
      "recreate it when its .env changed, so it reads them (down for a moment)",
    ],
    async execute(ctx) {
      const text = await ctx.read(envPath);
      if (text === null) return { changed: false, note: `${envPath} is gone; nothing told` };
      const lines = parseEnv(text);
      const current = kvValues(lines);
      const contract = new Set([...sibling.env.map((r) => r.key), ...sibling.unmanaged]);
      const ops = suiteOps(sibling.id, current, { ...peers, [sibling.id]: { installDir: sibling.installDir, origin: "" } }, installed)
        .filter((op) => contract.has(op.key) && effectiveValue(current[op.key] ?? "") !== op.value);
      if (ops.length === 0) return { changed: false, note: "already knows them" };
      const next = serializeEnv(applySeedOps(lines, ops));
      await ctx.write(envPath, next, ENV_MODE);
      const values = readEnvValues(next);
      const files = values.get("COMPOSE_FILE")?.split(":").filter(Boolean) ?? [...sibling.stack.composeFiles];
      await dockerMust(
        ctx,
        [...composeBaseArgv(sibling.installDir, files), "up", "-d"],
        `docker could not recreate ${sibling.name} with the new addresses`,
        `foxden restart ${sibling.word}   once what docker said above is fixed`,
        { env: composeEnv(values) },
      );
      return { changed: true, note: `set ${ops.map((op) => op.key).join(", ")}; recreated` };
    },
  };
}

/** The managed backup passphrase file when the wizard did not ask for one:
 * only recall's flow prompts; others get the same 0600 seed under their id. */
export function defaultPassphraseFile(productId: string): string {
  return `/etc/foxden/${productId}-backup.pass`;
}

/**
 * The passphrase file one product's backups use. The wizard's question is Arctic's (`recallSelected` in steps.ts), so
 * its answer is Arctic's alone; every other product keeps the file its `.env` already names (a box installed before,
 * or one an operator chose: moving the key would leave the backups made with it unreadable), else its own default.
 * Until H15 (F4) a combined install with Arctic gave every product Arctic's file.
 */
export function passphraseFileFor(productId: string, answers: Answers, current: Readonly<Record<string, string>> = {}): string {
  if (productId === "recall" && answers.backupPassphraseFile) return answers.backupPassphraseFile;
  return effectiveValue(current.BACKUP_PASSPHRASE_FILE ?? "") || defaultPassphraseFile(productId);
}

/** Compare values without copying quotes or comments into an identity URL. */
function configured(value: string | undefined): string | undefined {
  return value === undefined ? undefined : effectiveValue(value) || undefined;
}

/** A conflict is an explicit migration, never an implicit installer repair.
 * Name the keys, never their values: feed secrets must not reach error logs. */
function assertPairing(manifest: Manifest, current: Record<string, string>, expected: Record<string, string>): void {
  // Who manages Fennec's people is the operator's choice, not identity plumbing: say how to make it, by name.
  // (The other products' people answer never throws: `peopleFor` leaves a set value and says so.)
  if (manifest.id === "fennec" && expected.PEOPLE_MANAGED_BY !== undefined) {
    for (const key of ["PEOPLE_MANAGED_BY", "ACCESS_ENFORCEMENT"]) {
      const held = configured(current[key]);
      if (expected[key] === undefined || held === undefined || held === expected[key]) continue;
      throw new Error(`foxden install: Fennec's ${key} is already set, and not to ${expected[key]}, which this install's ` +
        `--people ${expected.PEOPLE_MANAGED_BY === "admin" ? "admin" : "own"} needs. Choose --people to match it, or change it first with ` +
        `\`foxden settings set ${key} ${expected[key]} --product fennec\`; existing access is not changed automatically.`);
    }
  }
  if (manifest.id === "recall" && expected.MEMBERSHIP_ADMIN_URL) {
    const admission = configured(current.ARCTIC_ADMISSION)?.toLowerCase();
    if (admission && admission !== "open") {
      throw new Error("foxden install: Arctic's ARCTIC_ADMISSION uses local invitations. Reconcile admission before moving membership to customer Admin; existing access will not be changed automatically.");
    }
  }
  for (const [key, value] of Object.entries(expected)) {
    const held = configured(current[key]);
    if (held !== undefined && held !== configured(value)) {
      throw new Error(`foxden install: ${manifest.title}'s ${key} conflicts with the customer Admin pairing. ` +
        "Reconcile the existing identity configuration before retrying; use foxden settings domain for an intentional hostname change.");
    }
  }
}

/** Pair selected products with the customer's Admin, using one secret per app.
 * Both existing halves must agree. A standalone product keeps its own sign-in.
 * Arctic explicitly retains self-hosted mode and its current edge gate; naming
 * an Admin issuer must not silently turn it into a hosted deployment. */
export function pairingFor(
  inputs: readonly ProductPlanInput[],
  baseDomain: string,
  /** The `people` answer: who manages people. Paired, Admin unless said otherwise; Fennec's word is its own. */
  people = "admin",
): Record<string, Record<string, string>> {
  const fennecPeople = people === "admin" ? "admin" : "fennec";
  const admin = inputs.find((i) => i.manifest.id === "management");
  if (!admin) return {};
  const issuer = `https://${productHost(admin.manifest, baseDomain)}`;
  const adminKeys: Record<string, string> = {};
  const out: Record<string, Record<string, string>> = {};
  for (const input of inputs) {
    const suffix = adminPairable()[input.manifest.id];
    if (!suffix) continue;
    const feedKey = `FEED_SECRET_${suffix}`;
    const adminFeed = admin.facts.envValues[feedKey];
    const productFeed = input.facts.envValues.CODEFOX_AUTH_FEED_SECRET;
    // Retain the raw .env spelling when copying an existing secret, including
    // any quoting. Comparison below uses the effective value on both sides.
    const feed = configured(adminFeed) ? adminFeed! : configured(productFeed) ? productFeed! : hex32();
    adminKeys[feedKey] = feed;
    adminKeys[`${suffix}_ORIGIN`] = `https://${productHost(input.manifest, baseDomain)}`;
    const keys: Record<string, string> = {
      CODEFOX_AUTH_FEED_SECRET: feed, CODEFOX_AUTH_ISSUER: issuer, CODEFOX_AUTH_ORIGIN: issuer,
      ...(input.manifest.id === "recall" ? {
        ARCTIC_DEPLOYMENT: "selfhost",
        // Admin owns membership in this combined install, including removing
        // access from sessions that were issued before a grant was revoked.
        ACCESS_ENFORCEMENT: "enforce",
        MEMBERSHIP_ADMIN_URL: `${issuer}/people`,
        ARCTIC_SIGN_IN_MANAGED_BY: "Foxden server configuration",
      } : {}),
      // Admin managing Fennec's people needs enforce, or Fennec refuses to boot (products/crm/.env.example).
      ...(input.manifest.id === "fennec" ? {
        PEOPLE_MANAGED_BY: fennecPeople,
        ...(fennecPeople === "admin" ? { ACCESS_ENFORCEMENT: "enforce" } : {}),
      } : {}),
    };
    assertPairing(input.manifest, input.facts.envValues, keys);
    out[input.manifest.id] = keys;
  }
  if (Object.keys(out).length === 0) return {};
  assertPairing(admin.manifest, admin.facts.envValues, { ...adminKeys, APP_ORIGIN: issuer });
  out[admin.manifest.id] = { ...adminKeys, APP_ORIGIN: issuer };
  return out;
}

/** Sequential per-product plans, step ids namespaced `<productId>:<stepId>` so
 * one resumable state file holds the box, preceded by ONE hoisted firewall step
 * and followed by ONE shared-ingress epilogue. Each plan's `answers.domain` is
 * ITS host; a product that never prompted for a passphrase file still gets one,
 * so no product's nightly backups silently run unencrypted. */
export function buildMultiPlan(
  inputs: readonly ProductPlanInput[],
  answers: Answers,
  opts: MultiPlanOptions = {},
): MultiPlan {
  const arctic = inputs.find((i) => i.manifest.id === "recall");
  const combined = arctic && inputs.some((i) => i.manifest.id !== "recall" && i.manifest.ingress.mode === "shared");
  if (combined) {
    if (!inputs.some((i) => i.manifest.id === "management")) {
      throw new Error("Combined Arctic installation requires customer Admin in the selection.");
    }
    if (arctic.facts.envExists) assertSharedInstallation(arctic.manifest, arctic.facts.envValues);
    if (arctic.options.force && arctic.facts.envExists) throw new Error("Combined Arctic installation cannot replace an existing configuration with --force. Preserve the recorded layout and credentials.");
    const projected = sharedManifest(arctic.manifest);
    if (arctic.facts.envExists && effectiveValue(arctic.facts.envValues.APP_URL ?? "") !== `https://${productHost(projected, answers.domain ?? "")}`) {
      throw new Error("The requested Arctic host differs from its recorded APP_URL. Use foxden settings domain for an intentional hostname change before re-running init.");
    }
    inputs = inputs.map((i) => i === arctic ? { ...i, manifest: projected } : i);
  }
  const retainedArctic = arctic ? undefined : opts.installedArctic;
  if (retainedArctic) assertSharedInstallation(retainedArctic.manifest, retainedArctic.envValues);
  if (combined || retainedArctic) {
    if (!opts.box) throw new Error("Combined Arctic installation requires measured server resources before planning.");
    const manifests = [...inputs.map((i) => i.manifest),
      ...(opts.installedShared ?? []).filter((m) => !inputs.some((i) => i.manifest.id === m.id)),
      ...(retainedArctic ? [retainedArctic.manifest] : [])];
    const sizing = combinedCapacity(manifests, opts.box,
      arctic?.facts.envExists ? arctic.facts.envValues : retainedArctic?.envValues,
      [...inputs.filter((i) => i.facts.envExists).map((i) => i.manifest.id),
        ...(opts.installedShared ?? []).map((m) => m.id), ...(retainedArctic ? ["recall"] : [])]);
    if (sizing.verdict === "refuse") throw new Error("This server cannot carry the selected and installed apps at their required capacity. Add resources or use a separate Arctic server.");
    inputs = inputs.map((i) => ({ ...i, facts: { ...i.facts, tier: sizing.products.find((p) => p.id === i.manifest.id)!.tier.id } }));
  }
  const pairing = pairingFor(inputs, answers.domain ?? "", answers.people);
  // The suite-wide answers per product: people (Fennec's is in `pairing`) and AI, each with what it left out and why.
  const people = Object.keys(pairing).length === 0 ? { keys: {}, notes: {} } : peopleFor(inputs, answers.people ?? "admin", new Set(Object.keys(pairing)));
  const ai = aiFor(inputs, answers);
  const suiteFor = (id: string) => ({
    keys: { ...people.keys[id], ...ai.keys[id] },
    notes: [...(people.notes[id] ?? []), ...(ai.notes[id] ?? [])],
  });
  const linkPeers = Object.fromEntries(inputs.map((i) => [i.manifest.id, {
    installDir: i.options.installDir,
    origin: `https://${productHost(i.manifest, answers.domain ?? "")}`,
  }]));
  const installedSiblings = [...(opts.installedShared ?? []).filter((m) => !inputs.some((i) => i.manifest.id === m.id)), ...(retainedArctic ? [retainedArctic.manifest] : [])];
  const installedPeers = installedSiblings.map((m) => m.id);
  // From the base domain, never from one app's own address below.
  const company = opts.company ?? companyDomain(answers);
  const products: ProductPlan[] = inputs.map(({ manifest, facts, options }) => {
    const host = productHost(manifest, answers.domain ?? "");
    const backupPassphraseFile = passphraseFileFor(manifest.id, answers, facts.envValues);
    const productAnswers: Answers = { ...answers, domain: host, backupPassphraseFile };
    const paired = pairing[manifest.id];
    const plan = buildPlan(manifest, productAnswers, facts, { ...options, ...(paired ? { pairing: paired } : {}), ...(company ? { company } : {}), suite: suiteFor(manifest.id), linkPeers, installedPeers, installedSiblings });
    plan.steps = plan.steps.filter((s) => s.id !== "firewall");
    for (const step of plan.steps) {
      step.id = `${manifest.id}:${step.id}`;
      step.title = `[${manifest.title}] ${step.title}`;
    }
    return { id: manifest.id, name: manifest.name, installDir: options.installDir, url: `https://${host}`, plan, backupPassphraseFile };
  });

  const selectedShared = inputs.map((i) => i.manifest).filter((m) => m.ingress.mode === "shared");
  const extraShared = (opts.installedShared ?? []).filter(
    (m) => m.ingress.mode === "shared" && !inputs.some((i) => i.manifest.id === m.id),
  );
  const allShared = [...selectedShared, ...extraShared];
  let arcticRoute: { host: string; installDir: string } | undefined;
  if (combined) arcticRoute = { host: productHost(inputs.find((i) => i.manifest.id === "recall")!.manifest, answers.domain ?? ""), installDir: arctic.options.installDir };
  if (retainedArctic) {
    const origin = effectiveValue(retainedArctic.envValues.APP_URL ?? "");
    const host = origin.replace(/^https:\/\//, "");
    checkedIngressHost(host);
    arcticRoute = { host, installDir: retainedArctic.manifest.installDir };
  }
  const openHttp = allShared.length > 0 || (opts.ingressInstalled ?? false);

  return {
    products,
    firewallStep: buildFirewallStep(
      inputs.map((i) => i.manifest),
      openHttp,
      // One box, so one input's --reset-firewall is the box's.
      inputs.some((i) => i.options.resetFirewall === true),
      inputs.find((i) => i.options.sshPort)?.options.sshPort ?? null,
      // Every input carries the same run's environment (`runMulti`).
      inputs[0]?.options.env ?? {},
    ),
    ingressSteps: selectedShared.length > 0 ? buildIngressSteps(allShared.filter((m) => m.id !== "recall"), answers, { arctic: arcticRoute, tlsMode: opts.tlsMode }) : null,
    siblingSteps: installedSiblings.map((m) => siblingSuiteStep(m, linkPeers, [...installedPeers, ...inputs.map((i) => i.manifest.id)])),
  };
}
