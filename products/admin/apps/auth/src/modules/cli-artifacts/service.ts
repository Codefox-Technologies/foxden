import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { generateToken, hashToken } from "@/common/crypto";
import { newId } from "@/common/ids";
import { env } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { cliInstallCodes, identities, orgs } from "@/db/schema";

/**
 * Serving the foxden CLI without handing anybody a GitHub token.
 *
 * Why this module exists at all: GitHub has no permission that grants release
 * assets on their own — they live under **Contents**, so the smallest token
 * that can download `foxden-linux-x64` can also `git clone` the whole private
 * monorepo. Every previous install path required exactly such a token, which
 * is why nobody outside the org could be given the CLI.
 *
 * The shape here inverts it. One PAT lives in this app's environment
 * (`FOXDEN_RELEASE_TOKEN`, sops-managed, `Contents: read` on the foxden repo
 * and nothing else). Callers never see it: they present a credential of ours —
 * a live CLI token, or an install code minted for their org — and this module
 * streams the release bytes back. What a recipient holds is worth exactly one
 * thing, is revocable from the console, and is useless anywhere else on
 * GitHub.
 *
 * The two verification artifacts travel the same way, deliberately: a client
 * that could fetch the binary but not `SHA256SUMS.sig` would quietly fall back
 * to "checksum only", and the gate that matters would be the one that never
 * arrived.
 */

/** The repo releases are cut from. Matches `tools/foxden/src/release.ts`. */
const REPO = "Codefox-Technologies/foxden";
const GITHUB_API = "https://api.github.com";
/** Long enough for a 60–90 MB asset on a bad hotel connection. */
const ASSET_TIMEOUT_MS = 120_000;
const API_TIMEOUT_MS = 15_000;

/**
 * Exactly what may be downloaded. An allowlist, not a pattern: this route
 * takes a path segment from an unauthenticated-ish caller and turns it into a
 * GitHub asset name, and "any asset on any release" is a broader grant than
 * the credential is meant to buy. Every name here is something the install
 * script or `foxden self-update` actually asks for.
 */
export const DOWNLOADABLE_ASSETS = [
  "foxden-linux-x64",
  "foxden-linux-arm64",
  "foxden-darwin-arm64",
  "foxden-darwin-x64",
  "foxden-windows-x64.exe",
  "SHA256SUMS",
  "SHA256SUMS.sig",
  "SHA256SUMS.pem",
] as const;

export type DownloadableAsset = (typeof DOWNLOADABLE_ASSETS)[number];

export function isDownloadableAsset(name: string): name is DownloadableAsset {
  return (DOWNLOADABLE_ASSETS as readonly string[]).includes(name);
}

/** A release tag is `foxden-v<semver-ish>`; `latest` resolves to the newest. */
const TAG_PATTERN = /^foxden-v[0-9A-Za-z.\-+]{1,64}$/;

/**
 * `foxden-v0.1.0-rc.10` → [0, 1, 0, 10]; a final release carries Infinity in
 * the rc slot so it beats every candidate of its version. Null for a tag
 * that is not a version (`foxden-v0.0.0-test`), which is never "newest".
 */
export function versionRank(tag: string): number[] | null {
  const m = /^foxden-v(\d+)\.(\d+)\.(\d+)(?:-rc\.(\d+))?$/.exec(tag);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? Infinity : Number(m[4])];
}

/**
 * The newest tag by version, not by list position. GitHub orders
 * `/releases` by tag name, so `rc.9` sits above `rc.10` and "the first
 * non-draft entry" handed rc.9 to a machine that could have had rc.10.
 */
export function newestTag(tags: string[]): string | null {
  let best: { tag: string; rank: number[] } | null = null;
  for (const tag of tags) {
    const rank = versionRank(tag);
    if (!rank) continue;
    if (!best || compareRank(rank, best.rank) > 0) best = { tag, rank };
  }
  return best?.tag ?? null;
}

function compareRank(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

export function isValidTag(tag: string): boolean {
  return tag === "latest" || TAG_PATTERN.test(tag);
}

// Install codes

export interface MintedInstallCode {
  id: string;
  /** Shown to the minter ONCE. Only its hash is stored. */
  code: string;
  expiresAt: Date;
}

/** Thirty days: long enough to survive a procurement cycle, short enough that
 * a code found in an old email thread has usually expired on its own. */
const INSTALL_CODE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** A team code: short enough to read out loud, and enough uses for every
 * machine a team will ever install on. The 12 characters below carry ~70
 * bits, behind the same per-IP rate limit as everything else on the route. */
export const TEAM_CODE_MAX_USES = 1000;
export const SHORT_CODE_LENGTH = 12;
/** No 0/O, 1/l/I — a code that gets typed from a screen must not have them. */
const SHORT_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";

export function generateShortCode(length = SHORT_CODE_LENGTH): string {
  const bytes = new Uint8Array(length * 2);
  crypto.getRandomValues(bytes);
  let out = "";
  // Rejection sampling keeps every character equally likely.
  const limit = 256 - (256 % SHORT_CODE_ALPHABET.length);
  for (let i = 0; i < bytes.length && out.length < length; i++) {
    const b = bytes[i] ?? 0;
    if (b < limit) out += SHORT_CODE_ALPHABET[b % SHORT_CODE_ALPHABET.length];
  }
  return out.length === length ? out : generateShortCode(length);
}

export async function mintInstallCode(
  db: DbOrTx,
  input: {
    orgId: string;
    createdBy: string;
    label?: string | null;
    maxUses?: number;
    ttlMs?: number;
    /** A team code — 12 readable characters instead of a 43-character token. */
    short?: boolean;
  },
): Promise<MintedInstallCode> {
  const code = input.short ? generateShortCode() : generateToken();
  const id = newId("ins");
  const expiresAt = new Date(Date.now() + (input.ttlMs ?? INSTALL_CODE_TTL_MS));
  await db.insert(cliInstallCodes).values({
    id,
    codeHash: hashToken(code, "install_code"),
    orgId: input.orgId,
    createdBy: input.createdBy,
    label: input.label ?? null,
    ...(input.maxUses !== undefined ? { maxUses: input.maxUses } : {}),
    expiresAt,
  });
  return { id, code, expiresAt };
}

export interface RedeemedCode {
  id: string;
  orgId: string;
}

/**
 * Spend one use of an install code, or refuse.
 *
 * One atomic conditional UPDATE, for the same reason the device grant is built
 * that way: read-then-write lets two concurrent downloads both observe the
 * last remaining use. The `where` clause carries every precondition — not
 * revoked, not expired, uses still below the cap — so a zero-row result IS the
 * refusal, and no caller can forget one of the three checks.
 */
export async function redeemInstallCode(
  db: DbOrTx,
  code: string,
  ip: string | null,
): Promise<RedeemedCode | null> {
  const rows = await db
    .update(cliInstallCodes)
    .set({
      uses: sql`${cliInstallCodes.uses} + 1`,
      lastUsedAt: new Date(),
      lastUsedIp: ip,
    })
    .where(spendable(code))
    .returning({ id: cliInstallCodes.id, orgId: cliInstallCodes.orgId });

  const row = rows[0];
  return row ? { id: row.id, orgId: row.orgId } : null;
}

/**
 * Whether a code COULD be spent right now, without spending it.
 *
 * For the download route, which must not charge a use for bytes it then
 * fails to serve: a code that meets the console while GitHub is down (or the
 * release lacks the asset) used to lose a use per 503, and a default code
 * carries only eight. The route checks here, starts the stream, and only then
 * redeems — same predicate, so the answer can only change between the two by
 * a concurrent redemption, which the atomic UPDATE still refuses correctly.
 */
export async function peekInstallCode(db: DbOrTx, code: string): Promise<RedeemedCode | null> {
  const rows = await db
    .select({ id: cliInstallCodes.id, orgId: cliInstallCodes.orgId })
    .from(cliInstallCodes)
    .where(spendable(code))
    .limit(1);
  const row = rows[0];
  return row ? { id: row.id, orgId: row.orgId } : null;
}

/** The three preconditions every redemption carries, as one `where`. */
function spendable(code: string) {
  return and(
    eq(cliInstallCodes.codeHash, hashToken(code, "install_code")),
    isNull(cliInstallCodes.revokedAt),
    gt(cliInstallCodes.expiresAt, new Date()),
    sql`${cliInstallCodes.uses} < ${cliInstallCodes.maxUses}`,
  );
}

export async function revokeInstallCode(db: DbOrTx, id: string): Promise<boolean> {
  const rows = await db
    .update(cliInstallCodes)
    .set({ revokedAt: new Date() })
    .where(and(eq(cliInstallCodes.id, id), isNull(cliInstallCodes.revokedAt)))
    .returning({ id: cliInstallCodes.id });
  return rows.length > 0;
}

export interface InstallCodeRow {
  id: string;
  orgId: string;
  orgName: string | null;
  label: string | null;
  createdByEmail: string | null;
  maxUses: number;
  uses: number;
  expiresAt: Date;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  createdAt: Date;
}

/** For the console list. Never returns a code — there is nothing to return. */
export async function listInstallCodes(db: Db, orgId?: string): Promise<InstallCodeRow[]> {
  const rows = await db
    .select({
      id: cliInstallCodes.id,
      orgId: cliInstallCodes.orgId,
      orgName: orgs.name,
      label: cliInstallCodes.label,
      createdByEmail: identities.email,
      maxUses: cliInstallCodes.maxUses,
      uses: cliInstallCodes.uses,
      expiresAt: cliInstallCodes.expiresAt,
      revokedAt: cliInstallCodes.revokedAt,
      lastUsedAt: cliInstallCodes.lastUsedAt,
      createdAt: cliInstallCodes.createdAt,
    })
    .from(cliInstallCodes)
    .leftJoin(orgs, eq(orgs.id, cliInstallCodes.orgId))
    .leftJoin(identities, eq(identities.id, cliInstallCodes.createdBy))
    .where(orgId ? eq(cliInstallCodes.orgId, orgId) : sql`true`)
    .orderBy(desc(cliInstallCodes.createdAt));
  return rows;
}

// GitHub — the only place the PAT is used

export class ReleaseUnavailable extends Error {}

/**
 * Whether this Admin can hand out the tool at all. `/api/cli/release` and `/api/cli/download` answer on every
 * Admin, but the bytes are Codefox's private releases, fetched with a token only Codefox's own Admin holds; without
 * it both answer 503. An install code made on such a server downloads nothing, so the page that makes them asks
 * this first.
 */
export function servesCliReleases(): boolean {
  return Boolean(env().FOXDEN_RELEASE_TOKEN);
}

function releaseToken(): string {
  const token = env().FOXDEN_RELEASE_TOKEN;
  if (!token) {
    // Fail closed and say which half is missing. Serving 500 here is correct:
    // the alternative is an install path that silently stops existing.
    throw new ReleaseUnavailable("FOXDEN_RELEASE_TOKEN is not configured on this deployment");
  }
  return token;
}

async function github(path: string, accept: string, signal: AbortSignal): Promise<Response> {
  return fetch(`${GITHUB_API}${path}`, {
    headers: {
      accept,
      authorization: `Bearer ${releaseToken()}`,
      "x-github-api-version": "2022-11-28",
      "user-agent": "codefox-auth/cli-artifacts",
    },
    signal,
    // GitHub answers asset downloads with a redirect to object storage, and
    // that redirect must NOT carry our Authorization header onward.
    redirect: "manual",
  });
}

export interface ResolvedRelease {
  tag: string;
  /** `foxden-v0.2.0` -> `0.2.0`. */
  version: string;
}

/** The newest `foxden-v*` release. Mirrors `latestTagFrom()` in the CLI. */
export async function latestRelease(): Promise<ResolvedRelease> {
  const res = await github(
    `/repos/${REPO}/releases?per_page=30`,
    "application/vnd.github+json",
    AbortSignal.timeout(API_TIMEOUT_MS),
  );
  if (!res.ok) throw new ReleaseUnavailable(`GitHub answered ${res.status} listing releases`);
  const body = (await res.json()) as Array<{ tag_name?: string; draft?: boolean }>;
  const tag = newestTag(
    body.filter((r) => !r.draft && typeof r.tag_name === "string" && TAG_PATTERN.test(r.tag_name)).map((r) => r.tag_name as string),
  );
  if (!tag) throw new ReleaseUnavailable("no foxden-v* release is published");
  return { tag, version: tag.replace(/^foxden-v/, "") };
}

/**
 * The bytes of one asset, as a streaming Response body.
 *
 * Two hops, both authenticated with the PAT and neither exposing it: resolve
 * the asset's numeric id from the release JSON, then ask for its
 * `application/octet-stream` representation. A private release asset cannot be
 * fetched from its browser download URL even with a token, which is why the id
 * lookup is not optional. The 302 to object storage is followed manually so
 * the Authorization header is dropped at the boundary — S3 rejects a request
 * carrying two credentials, and sending ours to a third party would be worse
 * than the rejection.
 */
export async function assetStream(
  asset: DownloadableAsset,
  tag: string,
): Promise<{ body: ReadableStream<Uint8Array>; size: string | null; tag: string }> {
  const resolved = tag === "latest" ? (await latestRelease()).tag : tag;

  const release = await github(
    `/repos/${REPO}/releases/tags/${encodeURIComponent(resolved)}`,
    "application/vnd.github+json",
    AbortSignal.timeout(API_TIMEOUT_MS),
  );
  if (!release.ok) throw new ReleaseUnavailable(`no release ${resolved} (GitHub answered ${release.status})`);
  const body = (await release.json()) as { assets?: Array<{ id?: number; name?: string; size?: number }> };
  const found = (body.assets ?? []).find((a) => a.name === asset);
  if (!found?.id) throw new ReleaseUnavailable(`release ${resolved} has no asset named ${asset}`);

  const download = await github(
    `/repos/${REPO}/releases/assets/${found.id}`,
    "application/octet-stream",
    AbortSignal.timeout(ASSET_TIMEOUT_MS),
  );

  // Follow the redirect ourselves, WITHOUT the Authorization header.
  const location = download.headers.get("location");
  const streamed =
    download.status >= 300 && download.status < 400 && location
      ? await fetch(location, { signal: AbortSignal.timeout(ASSET_TIMEOUT_MS) })
      : download;

  if (!streamed.ok || !streamed.body) {
    throw new ReleaseUnavailable(`could not download ${asset} from ${resolved} (${streamed.status})`);
  }
  return {
    body: streamed.body,
    size: streamed.headers.get("content-length") ?? (found.size ? String(found.size) : null),
    tag: resolved,
  };
}
