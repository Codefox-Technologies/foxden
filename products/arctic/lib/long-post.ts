import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

/** What a long POST came back with: the status line, Retry-After (seconds, as
 * sent) and the body parsed as JSON (null when it is not JSON). */
export interface LongPostAnswer {
  status: number;
  retryAfter: string | null;
  body: unknown;
}

/**
 * POST with no body and wait up to `timeoutMs` for the whole answer.
 *
 * Built on node:http rather than fetch because fetch (undici) gives up on a
 * server that has sent no response headers after 300 seconds
 * (UND_ERR_HEADERS_TIMEOUT, surfacing only as "fetch failed"), whatever
 * AbortSignal the caller passes. The re-transcribe endpoint answers only when
 * the whole call is decoded, which for an hour of audio takes longer than
 * that, so every pass failed at five minutes (ARC-165). Here the one bound is
 * the caller's.
 */
export function postAndWait(url: string, headers: Record<string, string>, timeoutMs: number): Promise<LongPostAnswer> {
  const target = new URL(url);
  const send = target.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = send(target, { method: "POST", headers: { ...headers, "Content-Length": "0" } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("error", reject);
      res.on("end", () => {
        clearTimeout(timer);
        let body: unknown = null;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          body = null;
        }
        const ra = res.headers["retry-after"];
        resolve({ status: res.statusCode ?? 0, retryAfter: typeof ra === "string" ? ra : null, body });
      });
    });
    const timer = setTimeout(() => req.destroy(new Error(`no answer within ${Math.round(timeoutMs / 1000)}s`)), timeoutMs);
    req.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    req.end();
  });
}

/**
 * POST a file as the request body and wait up to `timeoutMs` for the whole
 * answer (same answer shape and the same reasons as {@link postAndWait}). The
 * file is streamed from disk with its size as Content-Length, so a long
 * recording is never held in memory.
 */
export async function postFileAndWait(
  url: string,
  headers: Record<string, string>,
  filePath: string,
  contentType: string,
  timeoutMs: number,
): Promise<LongPostAnswer> {
  const { size } = await stat(filePath);
  const target = new URL(url);
  const send = target.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const file = createReadStream(filePath);
    const req = send(
      target,
      { method: "POST", headers: { ...headers, "Content-Type": contentType, "Content-Length": String(size) } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("error", fail);
        res.on("end", () => {
          clearTimeout(timer);
          let body: unknown = null;
          try {
            body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          } catch {
            body = null;
          }
          const ra = res.headers["retry-after"];
          resolve({ status: res.statusCode ?? 0, retryAfter: typeof ra === "string" ? ra : null, body });
        });
      },
    );
    function fail(err: Error): void {
      clearTimeout(timer);
      file.destroy();
      reject(err);
    }
    const timer = setTimeout(() => req.destroy(new Error(`no answer within ${Math.round(timeoutMs / 1000)}s`)), timeoutMs);
    req.on("error", fail);
    file.on("error", (err) => {
      req.destroy();
      fail(err);
    });
    file.pipe(req);
  });
}
