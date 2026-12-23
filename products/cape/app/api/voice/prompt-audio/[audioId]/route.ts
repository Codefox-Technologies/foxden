import { readFile, stat } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { clientIp } from "@/lib/auth/request-guard";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { promptAudio } from "@/lib/db/schema/prompts";
import { hasPrefix } from "@/lib/ids";
import { audioFile, verifyPromptAudioSignature } from "@/lib/prompts/files";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";

export const dynamic = "force-dynamic";

/**
 * Public: the carriers' `<Play>` fetchers send no credentials, so the URL is the grant. `?s=` is an HMAC of the audio id under
 * APP_SECRET; a wrong or missing one is a 404, like an id that does not exist.
 * Immutable, with ETag and Last-Modified: Twilio's `<Play>` caches by them, and without them every call re-fetches the file
 * before the caller hears a word.
 * Correctly signed requests are never rate-limited: one carrier IP fetches for every call on the line.
 */
const YEAR = 31_536_000;

function matches(header: string, etag: string): boolean {
  return header.split(",").map(t => t.trim().replace(/^W\//, "")).some(t => t === "*" || t === etag);
}

export async function GET(req: Request, ctx: { params: Promise<{ audioId: string }> }) {
  const { audioId } = await ctx.params;
  const e = env();
  const notFound = () => new Response("not_found", { status: 404, headers: { "cache-control": "no-store" } });
  if (!hasPrefix(audioId, "pau") || !verifyPromptAudioSignature(e.APP_SECRET, audioId, new URL(req.url).searchParams.get("s"))) {
    if (!rateLimit("prompt-audio-refused", clientIp(req) ?? "unknown", { max: 300, windowMs: 60_000 }))
      return new Response("rate_limited", { status: 429, headers: { "cache-control": "no-store" } });
    return notFound();
  }
  const [row] = await db.select({ storageKey: promptAudio.storageKey, contentType: promptAudio.contentType, sha256: promptAudio.sha256 })
    .from(promptAudio).where(eq(promptAudio.id, audioId));
  const file = row ? audioFile(e.STORAGE_DIR, row.storageKey) : null;
  const info = file ? await stat(file).catch(() => null) : null;
  if (!row || !file || !info?.isFile()) return notFound();
  const etag = `"${row.sha256}"`;
  const modified = new Date(Math.floor(info.mtimeMs / 1000) * 1000);
  const cache = { etag, "last-modified": modified.toUTCString(), "cache-control": `public, max-age=${YEAR}, immutable`, "x-robots-tag": "noindex" };
  const ifNoneMatch = req.headers.get("if-none-match"), ifModifiedSince = req.headers.get("if-modified-since");
  // RFC 9110: If-None-Match decides when present; If-Modified-Since only without it.
  const unchanged = ifNoneMatch !== null ? matches(ifNoneMatch, etag)
    : ifModifiedSince !== null && !Number.isNaN(Date.parse(ifModifiedSince)) && modified.getTime() <= Date.parse(ifModifiedSince);
  if (unchanged) return new Response(null, { status: 304, headers: cache });
  const bytes = await readFile(file).catch(() => null);
  if (!bytes) return notFound();
  return new Response(new Uint8Array(bytes), { headers: { ...cache, "content-type": row.contentType, "content-length": String(bytes.length) } });
}
