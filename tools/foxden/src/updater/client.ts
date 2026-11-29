/**
 * Client for the Arctic updater sidecar, ported from
 * `products/arctic/lib/updater-client.ts` onto `CommandRunner`: the sidecar
 * publishes no host port (decision D), so the request runs INSIDE the
 * `updater` container via `docker exec`.
 *  - `POST /apply`: HMAC over `signedGatewayPayload(ts, appId, "/apply", body)`,
 *    what `handler.sh#check_apply_auth` (L107-149) verifies. Signature and
 *    timestamp cross as `docker exec -e` NAMES only; the body goes on stdin.
 *  - `GET /status`: shared-secret header `x-<appId>-secret`
 *    (`handler.sh#check_status_auth`), also never in argv.
 * "Never in argv" rests on `RunOptions.env`: true for `LocalRunner`, and FALSE
 * for `SshRunner` until the 2026-09-04 audit put the shared secret in `ps` and
 * `/var/log/auth.log`; it now frames env over stdin ahead of the caller's (why
 * the apply body still arrives intact). `tests/unit/audit-ssh-secrets.test.ts`
 * asserts both. Transport is busybox `wget -qO-`, whose `--post-file=-` is
 * unreliable across builds, so the body goes to a `mktemp` file removed on
 * every exit path.
 */

import { SIGNATURE_HEADER, signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import { stripEscapes } from "../term/untrusted.ts";
import { shortSha } from "@codefox/shared/updates/build-stamp.ts";
import { JOURNAL_WORDS } from "@codefox/shared/updates/words.ts";
import type { Manifest } from "../manifest/schema.ts";
import type { CommandRunner, RunResult } from "../ports/runner.ts";

/** Arctic's sidecar id, default so recall-era callers keep their shape. It is
 * also the one sidecar whose automatic-update switch lives in the app. */
export const ARCTIC_APP_ID = "arctic-updater";
const DEFAULT_APP_ID = ARCTIC_APP_ID;
const APPLY_PATH = "/apply";
const TIMESTAMP_HEADER = "x-codefox-timestamp";
const CGI_BASE = "http://127.0.0.1:9010/cgi-bin";

/** Status header from the app id, per `handler.sh#check_status_auth`. */
export function statusSecretHeader(appId: string): string {
  return `x-${appId}-secret`;
}

/** 40-hex commit sha (`updater-client.ts`'s `TAG_PATTERN`), re-validated here:
 * the last stop before a signed, privileged request leaves the process. The
 * suite's one definition: what reaches `/apply` is what this accepts. */
export const TAG_PATTERN = /^[0-9a-f]{40}$/;

export type UpdaterJournal = {
  state:
    | "idle"
    | "starting"
    | "pulling"
    | "snapshotting"
    | "applying"
    | "verifying"
    | "rolling-back"
    /** Rollback step 6a: putting back the snapshot `snapshotPath` names. */
    | "restoring-db"
    | "succeeded"
    | "rolled-back"
    | "rollback-failed"
    | "interrupted"
    | "failed";
  tag?: string;
  prevTag?: string;
  error?: string;
  startedAt?: string;
  finishedAt?: string;
  polls?: number;
  snapshotPath?: string;
  /** Who started it: an operator's `/apply`, or the sidecar's own loop. */
  source?: "manual" | "auto";
  /** Whether the box was touched. A failure before the pull left it as it was.
   * This and `hold` are JSON booleans: `journal.sh` writes them bare, the way
   * it writes `polls`, never as a quoted "0"/"1". */
  changed?: boolean;
  /** The operator asked the loop not to put this tag straight back; it holds
   * until `:latest` moves past `heldDigest`. */
  hold?: boolean;
  heldDigest?: string;
  /** What the automatic-update loop last saw and decided (`auto.json`). */
  auto?: AutoState;
};

export type AutoState = {
  on: boolean;
  image?: string;
  checkedAt?: string;
  latest?: string;
  running?: string;
  decision?: string;
  reason?: string;
};

/** The sidecar's own lists, stated once in `journal.sh`: `journal_in_flight`
 * is the first, and `journal_gave_up` stops the loop on a tag that ended in the
 * second (a `failed` that changed nothing is retried after a backoff, and
 * `rollback-failed` stops it for every tag). */
export const IN_FLIGHT_STATES: ReadonlySet<UpdaterJournal["state"]> = new Set([
  "starting",
  "pulling",
  "snapshotting",
  "applying",
  "verifying",
  "rolling-back",
  // Rollback step 6a: the snapshot goes back before the previous containers.
  "restoring-db",
]);

export const GAVE_UP_STATES: ReadonlySet<UpdaterJournal["state"]> = new Set([
  "rolled-back",
  "rollback-failed",
  "interrupted",
  "failed",
]);

export function inFlight(j: UpdaterJournal | null): boolean {
  return j !== null && IN_FLIGHT_STATES.has(j.state);
}

export interface ApplyRequest {
  ts: string;
  signature: string;
  body: string;
}

/** The signed `/apply` request for `tag`, mirroring
 * `updater-client.ts#requestUpdate`: `signBody(signedGatewayPayload(ts, appId,
 * "/apply", body), secret)` over `body = JSON.stringify({tag})`. `hold` asks
 * the automatic-update loop to leave this build in place until a newer
 * `:latest` is published; it is sent only when asked for, so the body an
 * older sidecar verifies is unchanged. */
export function buildApplyRequest(
  secret: string,
  tag: string,
  appId: string = DEFAULT_APP_ID,
  opts: { hold?: boolean } = {},
): ApplyRequest {
  if (!TAG_PATTERN.test(tag)) {
    throw new Error(`foxden updater client: "${tag}" is not a 40-hex commit sha.`);
  }
  const ts = String(Date.now());
  const body = JSON.stringify(opts.hold ? { tag, hold: true } : { tag });
  const signature = signBody(signedGatewayPayload(ts, appId, APPLY_PATH, body), secret);
  return { ts, signature, body };
}

/** `<stack>-<service>-1`, compose's default; exported for exact-argv tests. */
export function updaterContainerName(stackName: string, containerService: string): string {
  return `${stackName}-${containerService}-1`;
}

// Fixed constant: stdin to a tmpfile (file header), POST with the signature and
// timestamp read from `docker exec -e`'s env, then always remove the tmpfile.
export const APPLY_SCRIPT = [
  'body_file=$(mktemp) || exit 1',
  'cat > "$body_file"',
  "wget -qO- \\",
  '  --header="content-type: application/json" \\',
  `  --header="${SIGNATURE_HEADER}: $FOXDEN_SIG" \\`,
  `  --header="${TIMESTAMP_HEADER}: $FOXDEN_TS" \\`,
  '  --post-file="$body_file" \\',
  `  ${CGI_BASE}${APPLY_PATH}`,
  "rc=$?",
  'rm -f "$body_file"',
  "exit $rc",
].join("\n");

export function statusScript(appId: string): string {
  return [
    "wget -qO- \\",
    `  --header="${statusSecretHeader(appId)}: $FOXDEN_STATUS_SECRET" \\`,
    `  ${CGI_BASE}/status`,
  ].join("\n");
}

/** Arctic's status script: kept as a constant for the exact-argv tests. */
export const STATUS_SCRIPT = statusScript(DEFAULT_APP_ID);

/** Delivers a built `/apply` from inside the `updater` container.
 * `req.signature`/`req.ts` cross only as bare `-e FOXDEN_SIG -e FOXDEN_TS`
 * names, `req.body` on stdin: never argv tokens, locally or over ssh. */
export async function deliverViaExec(
  runner: CommandRunner,
  stackName: string,
  req: ApplyRequest,
  containerService = "updater",
): Promise<RunResult> {
  const container = updaterContainerName(stackName, containerService);
  return runner.run(
    ["docker", "exec", "-i", "-e", "FOXDEN_SIG", "-e", "FOXDEN_TS", container, "sh", "-c", APPLY_SCRIPT],
    { env: { FOXDEN_SIG: req.signature, FOXDEN_TS: req.ts }, stdin: req.body },
  );
}

/** Best-effort status read from inside the container; `null` on non-zero exit
 * or unparsable body: `updater-client.ts`'s "render unknown" contract. */
export async function status(
  runner: CommandRunner,
  stackName: string,
  secret: string,
  containerService = "updater",
  appId: string = DEFAULT_APP_ID,
): Promise<UpdaterJournal | null> {
  const container = updaterContainerName(stackName, containerService);
  const result = await runner.run(
    ["docker", "exec", "-i", "-e", "FOXDEN_STATUS_SECRET", container, "sh", "-c", statusScript(appId)],
    { env: { FOXDEN_STATUS_SECRET: secret } },
  );
  if (result.code !== 0) return null;
  const trimmed = result.stdout.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as UpdaterJournal;
  } catch {
    return null;
  }
}

/** A tag the way every foxden surface prints one: the console's own short SHA (`shortSha`, 10 characters). */
export function shortTag(tag: string | null | undefined): string {
  return tag ? shortSha(tag) : "";
}

/** What a journal state is called to a person (`JOURNAL_WORDS`); the raw token stays in `--json`. */
export function journalWords(state: UpdaterJournal["state"] | string | undefined): string {
  const words = state ? (JOURNAL_WORDS as Record<string, { label: string }>)[state] : undefined;
  return words ? words.label.toLowerCase() : stripEscapes(String(state ?? "unknown"));
}

/** The sidecar's `/status` for `manifest`, or null when there is no sidecar or
 * `.env` (whose values must already be effective, `readEnvValues`') holds no
 * secret to ask with. The one place the secret lookup is spelled out. */
export async function journalOf(
  runner: CommandRunner,
  manifest: Manifest,
  env: ReadonlyMap<string, string>,
): Promise<UpdaterJournal | null> {
  const updater = manifest.updater;
  if (!updater) return null;
  const secret = (env.get(updater.secretEnv) ?? "").trim();
  if (!secret) return null;
  return status(runner, manifest.stack.name, secret, updater.container, updater.appId);
}

/** The journal when an update of `manifest` is running right now, else null:
 * including when there is no sidecar, no secret, or no answer: a caller asks
 * this to avoid restarting something mid-update, and an unreadable status is
 * not evidence that anything is running. */
export async function updaterBusy(
  runner: CommandRunner,
  manifest: Manifest,
  env: ReadonlyMap<string, string>,
): Promise<UpdaterJournal | null> {
  const journal = await journalOf(runner, manifest, env);
  return inFlight(journal) ? journal : null;
}
