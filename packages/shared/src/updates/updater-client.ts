/**
 * Client for the updater sidecar (`packages/updater`), the same for every product: one function set, parameterised
 * by the product's endpoint (its sidecar's app id and the variables it reads), never one copy per product.
 *
 * Fail closed. The sidecar is reached only when its secret is set explicitly; a URL alone never enables it, so an
 * install that never turned the updater on makes no call and shows read-only status. `updaterStatus` and
 * `updaterLatest` return null, never throw: they feed a settings page, and an unreachable sidecar must not break it.
 *
 * Arctic's `lib/updater-client.ts` was the first copy of this; it now binds this module with its own variable names.
 */

import { SIGNATURE_HEADER, signBody, signedGatewayPayload } from "../contracts/hmac.ts";

const TIMEOUT_MS = 5_000;
const APPLY_PATH = "/apply";

/** Where a product's sidecar is and how it is paired. */
export interface UpdaterEndpoint {
  /** The sidecar's `UPDATER_APP_ID` (`fennec-updater`): it picks the status header and is signed into /apply. */
  appId: string;
  /** Variable holding the sidecar's URL. Default `UPDATER_URL`. */
  urlVar?: string;
  /** Variable holding the shared secret. Default `UPDATER_SECRET`. */
  secretVar?: string;
  /** How the URL is resolved when the variable alone is not the answer (Arctic's stack default). */
  resolveUrl?: (env: Env) => string | undefined;
}

type Env = Record<string, string | undefined>;

export type UpdaterState =
  | "idle"
  | "starting"
  | "pulling"
  | "snapshotting"
  | "applying"
  | "verifying"
  | "rolling-back"
  | "restoring-db"
  | "succeeded"
  | "rolled-back"
  | "rollback-failed"
  | "interrupted"
  | "failed";

export type UpdaterJournal = {
  state: UpdaterState;
  tag?: string;
  prevTag?: string;
  error?: string;
  startedAt?: string;
  finishedAt?: string;
  polls?: number;
  snapshotPath?: string;
  source?: string;
  /** The loop's last look (journal.sh `auto_state_write`): present when the sidecar's own automatic updates ran. */
  auto?: UpdaterAuto;
};

export type UpdaterAuto = {
  on: boolean;
  image?: string;
  checkedAt?: string;
  latest?: string;
  running?: string;
  decision?: string;
  reason?: string;
};

/** A version tag this install can be asked to run: a full 40-hex-char commit SHA. */
export const TAG_PATTERN = /^[0-9a-f]{40}$/;

/** Journal states with work in flight; a panel polls while one holds. */
export const UPDATER_BUSY: readonly UpdaterState[] = [
  "starting",
  "pulling",
  "snapshotting",
  "applying",
  "verifying",
  "rolling-back",
  "restoring-db",
];

function config(ep: UpdaterEndpoint, env: Env): { url: string; secret: string } | null {
  const url = ep.resolveUrl ? ep.resolveUrl(env) : env[ep.urlVar ?? "UPDATER_URL"]?.trim();
  const secret = env[ep.secretVar ?? "UPDATER_SECRET"]?.trim();
  if (!url || !secret) return null;
  return { url: url.replace(/\/+$/, ""), secret };
}

/** The status header the sidecar checks (`handler.sh#status_header_var`): `x-<appId>-secret`. */
export function statusHeader(appId: string): string {
  return `x-${appId}-secret`;
}

export function updaterConfigured(ep: UpdaterEndpoint, env: Env = process.env): boolean {
  return config(ep, env) !== null;
}

async function getJson<T>(ep: UpdaterEndpoint, path: string, env: Env, fetchImpl: typeof fetch): Promise<T | null> {
  const cfg = config(ep, env);
  if (!cfg) return null;
  try {
    const res = await fetchImpl(`${cfg.url}${path}`, {
      headers: { [statusHeader(ep.appId)]: cfg.secret },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/** The sidecar's journal, with its automatic-update loop's last look as `auto`. Null when unconfigured or unreachable. */
export function updaterStatus(ep: UpdaterEndpoint, env: Env = process.env, fetchImpl: typeof fetch = fetch): Promise<UpdaterJournal | null> {
  return getJson<UpdaterJournal>(ep, "/status", env, fetchImpl);
}

/** What `:latest` is, resolved by the sidecar with the pull credentials only it holds (`handler.sh#route_latest`). */
/** `off`: the box's operator set `UPDATER_CHECK=0`, so the sidecar asked the registry nothing. */
export type UpdaterLatest = { latest: string | null; running: string | null; checkedAt: string; error?: string; off?: true };

export function updaterLatest(ep: UpdaterEndpoint, env: Env = process.env, fetchImpl: typeof fetch = fetch): Promise<UpdaterLatest | null> {
  return getJson<UpdaterLatest>(ep, "/latest", env, fetchImpl);
}

/**
 * Ask the sidecar to update to `tag`. Validated here even though the route already did: this is the last stop before
 * a signed, privileged POST leaves the process.
 */
export function requestUpdate(
  ep: UpdaterEndpoint,
  tag: string,
  env: Env = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true } | { ok: false; error: string }> {
  return apply(ep, { tag }, env, fetchImpl);
}

/**
 * Ask the sidecar to restart the build that is running: `tag` is that build, and the sidecar refuses any other
 * (`handler.sh#route_apply`). It is the update sequence with every container recreated (the snapshot first, the
 * health gate after, the way back if it does not come up), so a restart cannot leave the box worse than it found it.
 */
export function requestRestart(
  ep: UpdaterEndpoint,
  tag: string,
  env: Env = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true } | { ok: false; error: string }> {
  return apply(ep, { tag, restart: true }, env, fetchImpl);
}

async function apply(
  ep: UpdaterEndpoint,
  ask: { tag: string; restart?: true },
  env: Env,
  fetchImpl: typeof fetch,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const cfg = config(ep, env);
  if (!cfg) return { ok: false, error: "One-click update is not enabled on this install." };
  if (!TAG_PATTERN.test(ask.tag)) return { ok: false, error: "That is not a version this install can run." };

  const timestamp = String(Date.now());
  const body = JSON.stringify(ask);
  const signature = signBody(signedGatewayPayload(timestamp, ep.appId, APPLY_PATH, body), cfg.secret);

  try {
    const res = await fetchImpl(`${cfg.url}${APPLY_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-codefox-timestamp": timestamp, [SIGNATURE_HEADER]: signature },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 202) return { ok: true };
    // The sidecar's own sentence when it gives one: it knows why it refused better than a generic message does.
    try {
      const parsed = (await res.json()) as { error?: unknown };
      if (typeof parsed?.error === "string" && parsed.error) return { ok: false, error: parsed.error };
    } catch {
      // fall through
    }
    return { ok: false, error: "The updater service did not answer." };
  } catch {
    return { ok: false, error: "The updater service did not answer." };
  }
}
