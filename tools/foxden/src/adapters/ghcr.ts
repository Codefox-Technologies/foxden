/**
 * Resolves `:latest` to the 40-hex commit-sha tag sharing its manifest digest
 * on GHCR. `/apply` only accepts a 40-hex tag (handler.sh validates it), but
 * an operator running `foxden update` with no `--tag` thinks in `:latest`.
 * Tag *names* can be reused, so they are only a first filter: the digest
 * match is the proof.
 * Three registry calls: token exchange (Basic auth, pull scope) -> `:latest`'s
 * digest -> walk the tag list for a 40-hex tag with the same digest. `fetch`
 * is injected so tests never hit the network.
 * `foxden install` runs the same resolution to seed `TAG` (compose interpolates
 * `image: repo:${TAG:-latest}`, a tag slot, so no digest may go there). Each
 * caller names itself in `command` so the instruction says which one failed.
 * When nothing shares `:latest`'s digest (the image was rebuilt under `:latest`
 * alone), init asks: via `pinNewestWhenNoDigestMatch`, for the newest commit
 * tag instead, ordered by each image's own `created`; see `newestShaTag`.
 */

import type { Manifest } from "../manifest/schema.ts";
import { TAG_PATTERN } from "../updater/client.ts";

const TIMEOUT_MS = 10_000;
/** Bounds the tag-list walk: at `n=1000` a page, far past any repo here. */
const MAX_TAG_PAGES = 20;

// Both OCI and legacy Docker manifest/index types: GHCR serves either, and a
// mismatched Accept silently returns a different digest.
const MANIFEST_ACCEPT = [
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
].join(", ");

export interface ImagesConfig {
  default: string;
  repos: readonly string[];
}

export type GhcrResult =
  | {
      ok: true;
      sha: string;
      /** Absent on the digest match (the normal path). `false` only when
       * `pinNewestWhenNoDigestMatch` had to fall back to the newest commit
       * tag because nothing shared `:latest`'s digest, see below. */
      matchedLatest?: false;
      /** The operator-facing line for that fallback; absent otherwise. */
      why?: string;
    }
  | {
      ok: false;
      error: string;
      /** The registry answered 401/403: the package is private (no credentials given) or refused the ones given.
       * Unset when it could not be reached at all, which says nothing about access. */
      refused?: boolean;
    };

/** The `.env` key names the auth-failure instruction names: per-product,
 * because "check RECALL_REGISTRY_USERNAME" is wrong on a Fennec box. */
export interface ResolveLatestOptions {
  usernameKey?: string;
  tokenKey?: string;
  /** Instruction prefix; `foxden update` unless the caller says otherwise. */
  command?: string;
  /** `<host>/<org>` to resolve against: the product's `<X>_REGISTRY` mirror
   * when the box names one, so the sha shown is the one the updater pulls.
   * Absent is `images.default`. A mirror may speak GHCR's `/token` exchange or be a plain registry (`registry:2`,
   * read openly or with Basic auth). */
  registry?: string;
  /** When no 40-hex tag shares `:latest`'s digest, pin the newest 40-hex tag
   * instead of failing. `foxden install` asks for this: an unpinned box is the
   * one state `foxden update` cannot roll back from: while `foxden update`
   * does not: there, "which commit is :latest" is the whole question, and
   * moving production to a tag the operator did not ask for is not an answer. */
  pinNewestWhenNoDigestMatch?: boolean;
}

/** "ghcr.io/codefox-technologies/foxden-suite" -> host "ghcr.io", org "codefox-technologies". */
function splitRegistry(ref: string): { host: string; org: string } {
  const slash = ref.indexOf("/");
  return slash === -1 ? { host: ref, org: "" } : { host: ref.slice(0, slash), org: ref.slice(slash + 1) };
}

/** A box's registry pull pair and the registry it pulls from, read once: the
 * `.env` keys are whichever prompted rows answer `registryUsername` /
 * `registryToken`, so no product needs a case of its own. The pair is
 * optional: blank means every registry call is anonymous and no login is
 * made, which is all a public image needs. */
export interface PullPair {
  userKey?: string;
  tokenKey?: string;
  user: string;
  token: string;
  registry: string;
}

/** The `.env` keys whose prompted rows answer `registryUsername` /
 * `registryToken`: the pull pair's names on THIS product's box. `foxden install`
 * reads the same two off the wizard's answers, where there is no `.env` yet. */
export function registryKeys(manifest: Pick<Manifest, "env">): { userKey?: string; tokenKey?: string } {
  const keyFor = (answerKey: string) => manifest.env.find((r) => r.kind === "prompted" && r.answerKey === answerKey)?.key;
  return { userKey: keyFor("registryUsername"), tokenKey: keyFor("registryToken") };
}

export function pullPair(manifest: Pick<Manifest, "env" | "images">, env: ReadonlyMap<string, string>): PullPair {
  const { userKey, tokenKey } = registryKeys(manifest);
  const user = ((userKey ? env.get(userKey) : undefined) ?? "").trim();
  const token = ((tokenKey ? env.get(tokenKey) : undefined) ?? "").trim();
  const registry = (env.get(manifest.images.registryEnv) ?? "").trim() || manifest.images.default;
  return { ...(userKey ? { userKey } : {}), ...(tokenKey ? { tokenKey } : {}), user, token, registry };
}

/** Every registry read shares one contract: never throw at the caller, and a
 * non-2xx is "no answer". Callers keep only what is theirs: the header they
 * send, the header they read, the Link follow, the JSON parse. */
async function fetchOk(fetchImpl: typeof fetch, url: string, headers: Record<string, string>): Promise<Response | null> {
  let res: Response;
  try {
    res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    return null;
  }
  return res.ok ? res : null;
}

/** A response's JSON body, or null with no response or an unparsable one. */
async function jsonBody(res: Response | null): Promise<Record<string, unknown> | null> {
  if (!res) return null;
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function getRegistryToken(
  fetchImpl: typeof fetch,
  host: string,
  org: string,
  repo: string,
  username: string,
  token: string,
): Promise<{ auth: Record<string, string> | null; refused: boolean }> {
  // A blank pair asks anonymously: a public package answers, a private one does not.
  const headers: Record<string, string> =
    username && token ? { authorization: `Basic ${Buffer.from(`${username}:${token}`).toString("base64")}` } : {};
  const url = `https://${host}/token?scope=repository:${org}/${repo}:pull`;
  let res: Response;
  try {
    res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    return { auth: null, refused: false };
  }
  // GHCR: 401 for a private package asked anonymously, 403 for credentials it will not take.
  if (res.status === 401 || res.status === 403) return { auth: null, refused: true };
  const bearer = ((await jsonBody(res.ok ? res : null)) as { token?: string } | null)?.token;
  if (bearer) return { auth: { authorization: `Bearer ${bearer}` }, refused: false };
  // A plain registry (a mirror on `registry:2`) has no `/token`: it answers `/v2/` itself, openly or to the pair
  // as Basic auth, and every read after carries the same header.
  if (res.status !== 404) return { auth: null, refused: false };
  const plain = await fetchOk(fetchImpl, `https://${host}/v2/`, headers);
  return { auth: plain ? headers : null, refused: false };
}

async function manifestDigest(
  fetchImpl: typeof fetch,
  host: string,
  org: string,
  repo: string,
  reference: string,
  auth: Record<string, string>,
): Promise<string | null> {
  const url = `https://${host}/v2/${org}/${repo}/manifests/${reference}`;
  const res = await fetchOk(fetchImpl, url, { ...auth, accept: MANIFEST_ACCEPT });
  return res?.headers.get("docker-content-digest") ?? null;
}

/** Every tag on the repo, in the registry's order, following `Link: rel="next"`
 *: a registry pages the list, and a first page can stop long before a busy
 * repo's newest commit tags. A page that fails ends the walk with what came. */
async function listTags(
  fetchImpl: typeof fetch,
  host: string,
  org: string,
  repo: string,
  auth: Record<string, string>,
): Promise<string[]> {
  const tags: string[] = [];
  let url: string | null = `https://${host}/v2/${org}/${repo}/tags/list?n=1000`;
  for (let page = 0; url !== null && page < MAX_TAG_PAGES; page++) {
    const res = await fetchOk(fetchImpl, url, auth);
    const body = await jsonBody(res);
    if (!res || !body) break;
    tags.push(...((body as { tags?: string[] }).tags ?? []));
    url = nextPage(res.headers.get("link"), host);
  }
  return tags;
}

/** The `rel="next"` target of a `Link` header, made absolute; null when there is none. */
function nextPage(link: string | null, host: string): string | null {
  const next = link?.split(",").find((part) => /rel="?next"?/.test(part));
  const target = next ? /<([^>]+)>/.exec(next)?.[1] : undefined;
  if (!target) return null;
  return target.startsWith("/") ? `https://${host}${target}` : target;
}

/** How many tags the newest-tag fallback probes for a build date. The registry
 * tag list is not ordered by time (the spec says lexical, and 40-hex shas sort
 * meaninglessly), so the only honest ordering is each image's own `created`
 *: one manifest GET plus one config-blob GET per tag. A repo can carry
 * hundreds of commit tags; probing the tail of the list keeps the fallback to
 * a bounded handful of requests, and GHCR appends new tags at the end. */
const NEWEST_PROBE_LIMIT = 8;

/** GETs a JSON body under the registry's auth header, or null on any failure. */
async function getJson(
  fetchImpl: typeof fetch,
  url: string,
  auth: Record<string, string>,
  accept: string,
): Promise<Record<string, unknown> | null> {
  return jsonBody(await fetchOk(fetchImpl, url, { ...auth, accept }));
}

/** The image's build time (ms) for one tag: manifest → config blob → `created`.
 * A multi-arch tag is an index, so follow its first child manifest: every
 * arch of one commit is built together, so any child dates the tag. */
async function tagCreatedMs(
  fetchImpl: typeof fetch,
  host: string,
  org: string,
  repo: string,
  tag: string,
  auth: Record<string, string>,
): Promise<number | null> {
  const manifestUrl = (ref: string) => `https://${host}/v2/${org}/${repo}/manifests/${ref}`;
  let body = await getJson(fetchImpl, manifestUrl(tag), auth, MANIFEST_ACCEPT);

  const children = body?.manifests;
  if (Array.isArray(children)) {
    const child = children.find((m): m is { digest: string } => typeof (m as { digest?: unknown })?.digest === "string");
    if (!child) return null;
    body = await getJson(fetchImpl, manifestUrl(child.digest), auth, MANIFEST_ACCEPT);
  }

  const configDigest = (body?.config as { digest?: unknown } | undefined)?.digest;
  if (typeof configDigest !== "string") return null;

  const config = await getJson(
    fetchImpl,
    `https://${host}/v2/${org}/${repo}/blobs/${configDigest}`,
    auth,
    "application/json",
  );
  const created = config?.created;
  if (typeof created !== "string") return null;
  const ms = Date.parse(created);
  return Number.isNaN(ms) ? null : ms;
}

/** The newest 40-hex tag on the repo, by image build date, with the tag list's
 * own tail order as the fallback when no date is readable. `null` only when
 * the repo carries no 40-hex tag at all. */
async function newestShaTag(
  fetchImpl: typeof fetch,
  host: string,
  org: string,
  repo: string,
  shaTags: readonly string[],
  auth: Record<string, string>,
): Promise<{ tag: string; createdMs: number | null } | null> {
  const candidates = shaTags.slice(-NEWEST_PROBE_LIMIT);
  const last = candidates.at(-1);
  if (!last) return null;

  let best: { tag: string; createdMs: number } | null = null;
  for (const tag of candidates) {
    const createdMs = await tagCreatedMs(fetchImpl, host, org, repo, tag, auth);
    if (createdMs !== null && (best === null || createdMs > best.createdMs)) best = { tag, createdMs };
  }
  return best ?? { tag: last, createdMs: null };
}

/**
 * Resolves `:latest`'s 40-hex commit tag for `images.repos[0]`, the app
 * image, the canonical version source; the whole stack pulls at that TAG.
 * Any failure returns an operator-facing instruction, never a raw fetch error.
 */
export async function resolveLatestSha(
  images: ImagesConfig,
  username: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
  credKeys: ResolveLatestOptions = {},
): Promise<GhcrResult> {
  const command = credKeys.command ?? "foxden update";
  const { host, org } = splitRegistry(credKeys.registry || images.default);
  const repo = images.repos[0];
  if (!repo) {
    return { ok: false, error: `${command}: the manifest declares no images.repos to resolve.` };
  }

  const { auth, refused } = await getRegistryToken(fetchImpl, host, org, repo, username, token);
  if (!auth) {
    if (!username || !token) {
      const keys = credKeys.usernameKey && credKeys.tokenKey ? `${credKeys.usernameKey} and ${credKeys.tokenKey}` : "the registry pull pair";
      return {
        ok: false,
        error: `${command}: ${host}/${org}/${repo} did not answer without a login, so it is private. Set ${keys} in .env to a username and a token with read:packages.`,
        ...(refused ? { refused } : {}),
      };
    }
    const credHint =
      credKeys.usernameKey && credKeys.tokenKey
        ? `Check ${credKeys.usernameKey}/${credKeys.tokenKey} in .env`
        : "Check the registry credentials in .env";
    return {
      ok: false,
      error: `${command}: could not authenticate to GHCR. ${credHint}, and that the token has the read:packages scope.`,
      ...(refused ? { refused } : {}),
    };
  }

  const latestDigest = await manifestDigest(fetchImpl, host, org, repo, "latest", auth);
  // A mirror that copied only the commit tags has no `:latest`: init still pins the newest of them, below.
  if (!latestDigest && !credKeys.pinNewestWhenNoDigestMatch) {
    return {
      ok: false,
      error: `${command}: ${host} did not say which version of ${repo} is the newest. It may be down for a moment, or this server may not reach it.`,
    };
  }

  const tags = (await listTags(fetchImpl, host, org, repo, auth)).filter((t) => TAG_PATTERN.test(t));
  // Newest first: a registry appends, so the usual answer is one probe, and
  // the walk agrees with the updater's own (packages/updater/auto.sh).
  for (const tag of latestDigest ? [...tags].reverse() : []) {
    const digest = await manifestDigest(fetchImpl, host, org, repo, tag, auth);
    if (digest === latestDigest) {
      return { ok: true, sha: tag };
    }
  }

  // Nothing shares :latest's digest, the image was rebuilt under :latest
  // without a commit tag, or the matching tag was pruned. For a caller that
  // must write SOME pin (init), the newest commit tag is a far better answer
  // than `TAG=latest`: it is a real, re-pullable, rollback-able commit, and
  // it is what :latest was built from in every ordinary case.
  if (credKeys.pinNewestWhenNoDigestMatch) {
    const newest = await newestShaTag(fetchImpl, host, org, repo, tags, auth);
    if (newest) {
      const dated = newest.createdMs === null ? "" : ` (built ${new Date(newest.createdMs).toISOString().slice(0, 10)})`;
      return {
        ok: true,
        sha: newest.tag,
        matchedLatest: false,
        why:
          `${latestDigest ? `no commit tag on ${org}/${repo} matches :latest` : `${org}/${repo} has no :latest`}; pinned newest commit tag ` +
          `${newest.tag}${dated}. Run \`foxden update\` to move it, or re-run with --tag <sha>.`,
      };
    }
  }

  return {
    ok: false,
    error: `${command}: no 40-hex commit tag on ${org}/${repo} shares :latest's digest; pass --tag <sha> explicitly.`,
  };
}
