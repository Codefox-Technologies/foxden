import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Transform, type Readable } from "node:stream";
import type { FastifyInstance, FastifyReply } from "fastify";
import { transcribeWholeFileHttp, type WholeFileTranscribe } from "./worker/stt/http.js";

/**
 * One decode at a time holds real memory. FLAC runs about 40 to 70 MB an hour, so this covers the longest
 * meeting several times over.
 */
export const TRANSCRIBE_MAX_BYTES = 400 * 1024 * 1024;
/** What to tell the app when a busy stt server sent no Retry-After: admission.py's default. */
const TRANSCRIBE_RETRY_AFTER_SEC = 15;
/**
 * An import can be 5 hours of audio and waits in the same queue first. The app allows longer than this, so
 * this must not cut in first.
 */
const TRANSCRIBE_UPLOAD_TIMEOUT_MS = 120 * 60_000;
/** Younger ones may belong to a replica sharing the volume, so they stay. */
const STALE_UPLOAD_MS = 6 * 60 * 60_000;

export function languageOf(query: unknown): "ar" | undefined {
  return (query as { language?: unknown } | null)?.language === "ar" ? "ar" : undefined;
}

/**
 * One shape for the app's retry logic: a busy stt server's 503 and Retry-After pass through, any other failure
 * is a 502.
 */
export function answerTranscription(reply: FastifyReply, result: WholeFileTranscribe) {
  if (result.ok) return { text: result.text, duration: result.durationSec, segments: result.segments };
  if (result.busy) {
    return reply
      .code(503)
      .header("Retry-After", String(Math.ceil((result.retryAfterMs ?? TRANSCRIBE_RETRY_AFTER_SEC * 1000) / 1000)))
      .send({ error: `stt busy (${result.failure})` });
  }
  return reply.code(502).send({ error: `stt failed (${result.failure})` });
}

class UploadTooLarge extends Error {}

/** Stops an endless sender filling the disk: bodyLimit does not apply to a pass-through parser. */
function byteLimit(limit: number): Transform {
  let seen = 0;
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      seen += chunk.length;
      if (seen > limit) return cb(new UploadTooLarge());
      cb(null, chunk);
    },
  });
}

/**
 * Wired by hand instead of `pipeline`, so a failure settles at once even if the source never reports its own
 * close.
 */
function saveCapped(source: Readable, path: string, limit: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const cap = byteLimit(limit);
    const out = createWriteStream(path);
    let failed = false;
    const fail = (err: Error) => {
      if (failed) return;
      failed = true;
      source.unpipe(cap);
      cap.destroy();
      out.destroy();
      out.once("close", () => reject(err));
    };
    source.on("error", fail);
    source.on("close", () => {
      if (!source.readableEnded) fail(new Error("upload aborted"));
    });
    cap.on("error", fail);
    out.on("error", fail);
    out.on("close", () => {
      if (!failed) resolve();
    });
    source.pipe(cap).pipe(out);
  });
}

/**
 * In the recordings dir because that volume has room for a 400 MB file. The orphan sweep (`listRecordings`)
 * lists only `.mp4` and `.flac` directly inside the dir, so it never sees this folder.
 */
export function uploadDir(recordingsDir: string): string {
  return join(recordingsDir, ".transcribe-uploads");
}

export async function clearStaleUploads(recordingsDir: string, now = Date.now()): Promise<void> {
  const dir = uploadDir(recordingsDir);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  for (const name of names) {
    try {
      if (now - (await stat(join(dir, name))).mtimeMs > STALE_UPLOAD_MS) await rm(join(dir, name), { force: true });
    } catch {
      /* removed meanwhile */
    }
  }
}

/**
 * For the app's recording imports, because the bot-service is the one stt client. The body is streamed to
 * disk, never held in memory.
 */
export function registerTranscribeUpload(
  app: FastifyInstance,
  opts: { authed: (secret: string | undefined) => boolean; recordingsDir: string },
): void {
  app.addContentTypeParser("audio/flac", (_req, payload, done) => done(null, payload));

  app.post("/transcribe", async (req, reply) => {
    if (!opts.authed(req.headers["x-bot-secret"] as string | undefined)) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    // Close the connection rather than drain a body we turned away.
    const refuse = (code: number, error: string) => reply.code(code).header("Connection", "close").send({ error });
    const raw = req.headers["content-length"];
    if (raw === undefined) return refuse(411, "Content-Length required");
    const declared = /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isSafeInteger(declared)) return refuse(400, "Bad Content-Length");
    if (declared > TRANSCRIBE_MAX_BYTES) return refuse(413, "Recording too large to transcribe");
    if (declared === 0) return refuse(400, "Empty upload");

    const dir = uploadDir(opts.recordingsDir);
    await mkdir(dir, { recursive: true });
    const path = join(dir, `${randomUUID()}.flac`);
    let result: WholeFileTranscribe;
    try {
      try {
        await saveCapped(req.body as Readable, path, declared);
      } catch (err) {
        await rm(path, { force: true });
        if (err instanceof UploadTooLarge) return refuse(413, "Upload is larger than declared");
        req.log.warn({ err }, "transcribe upload aborted");
        return reply.code(400).header("Connection", "close").send({ error: "Upload interrupted" });
      }
      if ((await stat(path)).size !== declared) {
        await rm(path, { force: true });
        return refuse(400, "Upload shorter than declared");
      }
      result = await transcribeWholeFileHttp(path, TRANSCRIBE_UPLOAD_TIMEOUT_MS, languageOf(req.query));
    } finally {
      await rm(path, { force: true });
    }
    // Only after the file is gone, so a reply never outruns the cleanup.
    return answerTranscription(reply, result);
  });
}
