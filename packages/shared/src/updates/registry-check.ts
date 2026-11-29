/**
 * Is a newer image available than the one this container is running? One answer for every product.
 *
 * This answers a narrower question than "check for updates" usually implies: it does not diff features or
 * changelogs, it compares the `GIT_SHA` this image was built from (the same value `/api/health` reports, and the one
 * the deploy health gate rolls on) against the `GIT_SHA` baked into whatever image `<registry>/<image>:latest`
 * points at. Comparing that one field is deliberate: the registry's tag list has no ordering and no semver, and a
 * manifest's digest is a hash of its content, not a commit; the git SHA is the only value that cannot disagree with
 * what a running box reports about itself.
 *
 * Two ways to get the answer, one shape (`UpdateCheck`):
 *  - `createRegistryCheck`: the app asks the registry itself, with the pull pair in its own environment (Arctic's
 *    installs have always passed `RECALL_REGISTRY_*` to the app).
 *  - `sidecarCheck`: the app asks its updater sidecar (`GET /latest`), which holds the pull pair and runs the same
 *    digest-to-tag walk (`packages/updater/auto.sh`). No other product's app holds registry credentials, so this is
 *    how they learn there is a newer build without a second place to keep a secret.
 */

import { updaterLatest, type UpdaterEndpoint } from "./updater-client.ts";

type Env = Record<string, string | undefined>;

export type UpdateCheck =
  | { state: "off" }
  /** No way to ask on this box (no sidecar paired, no registry pair): the build is shown, the question is not. */
  | { state: "none"; running: string | null }
  | { state: "unknown"; running: string | null; error: string }
  | { state: "current"; running: string; latest: string; checkedAt: string }
  | { state: "available"; running: string; latest: string; checkedAt: string };

export const NO_STAMP_ERROR = "This image was built without a version stamp, so it cannot be compared.";
const DEFAULT_REGISTRY = "ghcr.io/codefox-technologies/foxden-suite";

/** Where a product's image lives and which variables carry its registry and pull pair. */
export interface RegistryConfig {
  /** Repository name under the registry path (`codefox-recall-app`). */
  image: string;
  /** Variable naming the registry. Unset, `DEFAULT_REGISTRY`. */
  registryVar: string;
  /** The pull pair (both or neither). Unset is an anonymous pull, not an error. */
  usernameVar: string;
  tokenVar: string;
  /** `off` in this variable turns the check off (nothing leaves the box unless an operator opts in). */
  offVar?: string;
}

interface Registry {
  host: string;
  repository: string;
}

export function registryFor(cfg: RegistryConfig, env: Env): Registry {
  const base = (env[cfg.registryVar]?.trim() || DEFAULT_REGISTRY).replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const slash = base.indexOf("/");
  if (slash === -1) return { host: base, repository: cfg.image };
  return { host: base.slice(0, slash), repository: `${base.slice(slash + 1)}/${cfg.image}` };
}

const TIMEOUT_MS = 5_000;
const MEMO_TTL_MS = 60_000;

const MANIFEST_ACCEPT = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

interface ManifestDoc {
  manifests?: { digest?: string; platform?: { os?: string; architecture?: string } }[];
  config?: { digest?: string };
}

function authHeader(cfg: RegistryConfig, env: Env): Record<string, string> {
  const user = env[cfg.usernameVar]?.trim();
  const token = env[cfg.tokenVar]?.trim();
  if (!user || !token) return {};
  return { Authorization: `Basic ${Buffer.from(`${user}:${token}`).toString("base64")}` };
}

async function fetchManifest(fetchImpl: typeof fetch, { host, repository }: Registry, token: string, ref: string): Promise<ManifestDoc> {
  const res = await fetchImpl(`https://${host}/v2/${repository}/manifests/${ref}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: MANIFEST_ACCEPT },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`manifest request failed (${res.status})`);
  return (await res.json()) as ManifestDoc;
}

async function fetchLatestGitSha(cfg: RegistryConfig, fetchImpl: typeof fetch, env: Env): Promise<string> {
  const reg = registryFor(cfg, env);
  const { host, repository } = reg;
  const tokenRes = await fetchImpl(`https://${host}/token?scope=repository:${repository}:pull&service=${host}`, {
    headers: authHeader(cfg, env),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  // 401/403 is a CREDENTIAL fault, not an unreachable registry; the two need different fixes.
  if (tokenRes.status === 401 || tokenRes.status === 403) throw new Error("REGISTRY_DENIED");
  if (!tokenRes.ok) throw new Error(`registry token request failed (${tokenRes.status})`);
  const token = ((await tokenRes.json()) as { token?: string })?.token;
  if (!token) throw new Error("registry token response had no token");

  const manifest = await fetchManifest(fetchImpl, reg, token, "latest");
  // An index fans out to one manifest per platform; CI only builds linux/amd64.
  let resolved: ManifestDoc = manifest;
  if (manifest.manifests && manifest.manifests.length > 0) {
    const entry = manifest.manifests.find((m) => m.platform?.os === "linux" && m.platform?.architecture === "amd64");
    if (!entry?.digest) throw new Error("manifest list had no linux/amd64 entry");
    resolved = await fetchManifest(fetchImpl, reg, token, entry.digest);
  }
  const configDigest = resolved.config?.digest;
  if (!configDigest) throw new Error("manifest had no config digest");

  const blobRes = await fetchImpl(`https://${host}/v2/${repository}/blobs/${configDigest}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!blobRes.ok) throw new Error(`config blob request failed (${blobRes.status})`);
  const blob = (await blobRes.json()) as { config?: { Env?: string[] } };
  const envEntry = blob.config?.Env?.find((e) => e.startsWith("GIT_SHA="));
  if (!envEntry) throw new Error("image config had no GIT_SHA build-arg");
  return envEntry.slice("GIT_SHA=".length);
}

export interface RegistryCheck {
  (env?: Env, fetchImpl?: typeof fetch): Promise<UpdateCheck>;
  /** Forget the 60-second memo (tests). */
  reset(): void;
}

/**
 * The registry-direct check for one product. Never throws (it feeds a settings page). Only a successful ladder run is
 * memoised: a network blip is retried on the next call, not cached as "unknown" for a minute.
 */
export function createRegistryCheck(cfg: RegistryConfig): RegistryCheck {
  let memo: { result: UpdateCheck; fetchedAt: number } | null = null;
  const check = (async (env: Env = process.env, fetchImpl: typeof fetch = fetch): Promise<UpdateCheck> => {
    // Checked first, before the memo: an operator who flips this on mid-session never gets a stale "on" result.
    if (cfg.offVar && env[cfg.offVar]?.trim().toLowerCase() === "off") return { state: "off" };

    const running = env.GIT_SHA || null;
    if (!running) return { state: "unknown", running: null, error: NO_STAMP_ERROR };
    if (memo && Date.now() - memo.fetchedAt < MEMO_TTL_MS) return memo.result;

    try {
      const latest = await fetchLatestGitSha(cfg, fetchImpl, env);
      const checkedAt = new Date().toISOString();
      const result: UpdateCheck = latest === running ? { state: "current", running, latest, checkedAt } : { state: "available", running, latest, checkedAt };
      memo = { result, fetchedAt: Date.now() };
      return result;
    } catch (err) {
      const denied = err instanceof Error && err.message === "REGISTRY_DENIED";
      return {
        state: "unknown",
        running,
        error: denied
          ? `The image registry refused this install's credentials. Check ${cfg.usernameVar} and ${cfg.tokenVar}: the pull token may have expired.`
          : "The image registry could not be reached.",
      };
    }
  }) as RegistryCheck;
  check.reset = () => {
    memo = null;
  };
  return check;
}

/**
 * The check through the sidecar. `none` when no sidecar is paired (nothing can be asked), `unknown` with the sidecar's
 * own words when it could not resolve `:latest`.
 */
export async function sidecarCheck(ep: UpdaterEndpoint, env: Env = process.env, fetchImpl: typeof fetch = fetch): Promise<UpdateCheck> {
  const running = env.GIT_SHA || null;
  if (!running) return { state: "unknown", running: null, error: NO_STAMP_ERROR };
  const got = await updaterLatest(ep, env, fetchImpl);
  if (!got) return { state: "none", running };
  if (got.off === true) return { state: "off" };
  if (!got.latest) return { state: "unknown", running, error: got.error ?? "The updater could not read the newest build from the registry." };
  const checkedAt = got.checkedAt;
  return got.latest === running ? { state: "current", running, latest: got.latest, checkedAt } : { state: "available", running, latest: got.latest, checkedAt };
}
