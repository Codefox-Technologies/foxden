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
 * 0078: a caller prompt's stored audio, fetched by the carrier's `<Play>` (and by an admin's preview). Public under
 * the `/api/voice` prefix like the hold music — Twilio's and Telnyx's fetchers send no credentials — so the URL is the
 * grant: `?s=` is an HMAC of the audio id under APP_SECRET (`lib/prompts/files.ts`); a wrong or missing one is a 404,
 * exactly like an id that does not exist. It says nothing about any call.
 *
 * **Cached for good.** The bytes behind a file are content-addressed and never rewritten, so the answer is
 * `immutable` for a year, with `ETag: "<sha256>"` and `Last-Modified`, and a revalidation (`If-None-Match`,
 * `If-Modified-Since`) is a bodiless 304. Twilio's `<Play>` caches by ETag and Last-Modified: without them every call
 * re-fetched a 1–2 MB WAV before the caller heard a word — dead air, and silence if the fetch failed.
 *
 * **Carriers are never rate-limited.** One carrier IP fetches for every call on the line, so a correctly signed
 * request is always served; only requests that fail the signature (guessing) count against 300 a minute per IP.
 */
const YEAR = 31_536_000;

/** Whether an `If-None-Match` list names this ETag (weak or strong, or `*`). */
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
  // RFC 9110 §13.1.3: If-None-Match decides when present; If-Modified-Since only without it.
  const unchanged = ifNoneMatch !== null ? matches(ifNoneMatch, etag)
    : ifModifiedSince !== null && !Number.isNaN(Date.parse(ifModifiedSince)) && modified.getTime() <= Date.parse(ifModifiedSince);
  if (unchanged) return new Response(null, { status: 304, headers: cache });
  const bytes = await readFile(file).catch(() => null);
  if (!bytes) return notFound();
  return new Response(new Uint8Array(bytes), { headers: { ...cache, "content-type": row.contentType, "content-length": String(bytes.length) } });
}
