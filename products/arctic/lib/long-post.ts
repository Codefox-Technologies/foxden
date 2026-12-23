import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

/** Retry-After is in seconds, as sent; the body is null when it is not JSON. */
export interface LongPostAnswer {
  status: number;
  retryAfter: string | null;
  body: unknown;
}

/**
 * node:http, not fetch: undici gives up after 300 seconds without response headers, whatever AbortSignal is
 * passed, and the re-transcribe endpoint answers only when the whole call is decoded.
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

/** Streamed from disk, so a long recording is never held in memory. */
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
