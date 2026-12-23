import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { hashToken } from "@/common/crypto";
import { env } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { cliInstallCodes } from "@/db/schema";

/**
 * GitHub cannot grant release assets without the repository, so one token lives in this app
 * (`FOXDEN_RELEASE_TOKEN`) and callers present a credential of ours: a live CLI token or an install code. They
 * never see the token.
 * The verification files travel the same way: a client that could not fetch `SHA256SUMS.sig` would quietly
 * fall back to "checksum only".
 */

/** Matches `tools/foxden/src/release.ts`. */
const REPO = "Codefox-Technologies/foxden";
const GITHUB_API = "https://api.github.com";
const ASSET_TIMEOUT_MS = 120_000;
const API_TIMEOUT_MS = 15_000;

/** An allowlist, not a pattern: a path segment from an outside caller becomes a GitHub asset name. */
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

type DownloadableAsset = (typeof DOWNLOADABLE_ASSETS)[number];

export function isDownloadableAsset(name: string): name is DownloadableAsset {
  return (DOWNLOADABLE_ASSETS as readonly string[]).includes(name);
}

const TAG_PATTERN = /^foxden-v[0-9A-Za-z.\-+]{1,64}$/;

/**
 * `foxden-v0.1.0-rc.10` is [0, 1, 0, 10]; a final release has Infinity in the rc slot. Null for a tag that is
 * not a version, which is never "newest".
 */
function versionRank(tag: string): number[] | null {
  const m = /^foxden-v(\d+)\.(\d+)\.(\d+)(?:-rc\.(\d+))?$/.exec(tag);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? Infinity : Number(m[4])];
}

/** By version, not list position: GitHub orders `/releases` by tag name, so `rc.9` sits above `rc.10`. */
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

interface RedeemedCode {
  id: string;
  orgId: string;
}

/**
 * One atomic conditional UPDATE: read-then-write would let two concurrent downloads both take the last use.
 * The `where` carries every precondition, so a zero-row result IS the refusal.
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
 * Checks without spending, because the download route must not charge a use for bytes it fails to serve: it
 * checks here, starts the stream and only then redeems. The atomic UPDATE still refuses a concurrent
 * redemption in between.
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

/** The three preconditions every redemption carries. */
function spendable(code: string) {
  return and(
    eq(cliInstallCodes.codeHash, hashToken(code, "install_code")),
    isNull(cliInstallCodes.revokedAt),
    gt(cliInstallCodes.expiresAt, new Date()),
    sql`${cliInstallCodes.uses} < ${cliInstallCodes.maxUses}`,
  );
}

export class ReleaseUnavailable extends Error {}

/**
 * Only Codefox's own Admin holds the token; without it both CLI routes answer 503. An install code made on
 * another server downloads nothing, so the page that makes them asks this first.
 */
export function servesCliReleases(): boolean {
  return Boolean(env().FOXDEN_RELEASE_TOKEN);
}

function releaseToken(): string {
  const token = env().FOXDEN_RELEASE_TOKEN;
  if (!token) {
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
    // GitHub redirects to object storage, and that redirect must NOT carry our Authorization header onward.
    redirect: "manual",
  });
}

interface ResolvedRelease {
  tag: string;
  version: string;
}

/** Mirrors `latestTagFrom()` in the CLI. */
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
 * A private asset cannot be fetched from its browser URL even with a token, so its numeric id is looked up
 * first. The 302 to object storage is followed by hand so the Authorization header is dropped: never send ours
 * to a third party, and S3 rejects two credentials.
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

  // Without the Authorization header.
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
