import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { uploadDir } from "./transcribeUpload.js";
import { cleanTranscript } from "./worker/stt/hallucination.js";
import { transcribeWithHttp } from "./worker/stt/http.js";
import type { SttResult } from "./worker/stt/index.js";

/**
 * A few seconds of 16 kHz mono 16-bit WAV, 32 KB each. The app holds the same cap (TAB_AUDIO_MAX_BYTES in
 * lib/tab-capture/contract.ts).
 */
export const TRANSCRIBE_LIVE_MAX_BYTES = 1024 * 1024;
const RETRY_AFTER_SEC = 5;

/**
 * One utterance of a tab meeting, sent as a live chunk so the stt server seats it ahead of whole recordings.
 * 503: not decoded, send it again. 502: the decode failed or its answer was lost.
 */
export function registerTranscribeLive(
  app: FastifyInstance,
  opts: { authed: (secret: string | undefined) => boolean; recordingsDir: string },
): void {
  app.addContentTypeParser("audio/wav", { parseAs: "buffer", bodyLimit: TRANSCRIBE_LIVE_MAX_BYTES }, (_req, body, done) =>
    done(null, body),
  );

  app.post(
    "/transcribe/live",
    {
      bodyLimit: TRANSCRIBE_LIVE_MAX_BYTES,
      // Refuse before the body is read.
      onRequest: async (req, reply) => {
        if (!opts.authed(req.headers["x-bot-secret"] as string | undefined)) {
          return reply.code(401).send({ error: "Unauthorized" });
        }
      },
    },
    async (req, reply) => {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) return reply.code(400).send({ error: "Send a WAV" });
      // Its leftovers are cleared at startup.
      const dir = uploadDir(opts.recordingsDir);
      await mkdir(dir, { recursive: true });
      const path = join(dir, `${randomUUID()}.wav`);
      let result: SttResult;
      try {
        await writeFile(path, req.body);
        result = await transcribeWithHttp(path);
      } finally {
        await rm(path, { force: true });
      }
      // Only after the file is gone, so a reply never outruns the cleanup.
      if (!result.failed) return { text: cleanTranscript(result.text) };
      return reply
        .code(result.retryable ? 503 : 502)
        .header("Retry-After", String(Math.ceil((result.retryAfterMs ?? RETRY_AFTER_SEC * 1000) / 1000)))
        .send({ error: `stt failed (${result.failure})` });
    },
  );
}
