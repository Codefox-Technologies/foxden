import { extractMeta } from "@/lib/ceremony/http";
import { db } from "@/lib/db/client";
import { rateLimit } from "@codefox/shared/http/rate-limit";
import { recordAccess } from "@/lib/seal/verify";
import { verifyUpload } from "@/lib/seal/verify-upload";

/**
 * Public upload verification (spec §6/§10). Deliberately unauthenticated:
 * anyone holding a file may ask what this instance can attest about it.
 * Guarded instead by a per-IP rate limit, a 25 MB size cap (declared AND
 * actual), and a 15 s time-box.
 */

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const TIME_BOX_MS = 15_000;
const TIMED_OUT = Symbol("verify-timed-out");

/**
 * Read the body in chunks with a running total: null once the total
 * passes `cap` (the reader is cancelled — at most cap + one chunk ever
 * held). Read errors propagate to the caller's 400.
 */
async function readBodyCapped(req: Request, cap: number): Promise<Buffer | null> {
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = Buffer.from(value);
    total += chunk.length;
    if (total > cap) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function POST(req: Request): Promise<Response> {
  const meta = extractMeta(req);
  if (!rateLimit("verify", meta.ip ?? "unknown", { max: 10, windowMs: 60_000 })) {
    return Response.json(
      { error: "Too many verification requests. Try again in a minute." },
      { status: 429 },
    );
  }

  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES) {
    return Response.json(
      { error: "File too large: the verification limit is 25 MB" },
      { status: 413 },
    );
  }
  // The declared length can lie (or be absent), so the body is STREAMED
  // against the cap — reading stops at the first over-cap chunk, never
  // buffering an arbitrarily large payload.
  let bytes: Buffer | null;
  try {
    bytes = await readBodyCapped(req, MAX_UPLOAD_BYTES);
  } catch {
    return Response.json({ error: "The request body could not be read" }, { status: 400 });
  }
  if (bytes === null) {
    return Response.json(
      { error: "File too large: the verification limit is 25 MB" },
      { status: 413 },
    );
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const work = verifyUpload(db, bytes);
    work.catch(() => {}); // a post-timeout failure must not crash the process
    const verdict = await Promise.race([
      work,
      new Promise<typeof TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(TIMED_OUT), TIME_BOX_MS);
      }),
    ]);
    if (verdict === TIMED_OUT) {
      return Response.json({ error: "Verification timed out. Try again." }, { status: 504 });
    }
    const matched = verdict.kind === "unknown" ? null : verdict.documentId;
    await recordAccess(db, matched ?? "unknown", "verified", meta);
    return Response.json(verdict);
  } catch (e) {
    console.error("upload verification failed", e);
    return Response.json({ error: "Something went wrong" }, { status: 500 });
  } finally {
    clearTimeout(timer);
  }
}
