import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";

export interface PostedFileAnswer {
  status: number;
  contentType: string;
  retryAfter: string | null;
  body: string;
}

/** The server did the work, and nobody read the answer. */
export class AnswerCutError extends Error {}

/**
 * node:http, not fetch: fetch gives up after 300 seconds without response headers whatever signal is passed,
 * and this server answers only when the recording is decoded. Streamed from disk, so an hour of audio is never
 * held in memory.
 */
export async function postFileForm(
  url: string,
  opts: { path: string; contentType: string; fields: Record<string, string>; headers?: Record<string, string>; timeoutMs: number },
): Promise<PostedFileAnswer> {
  const { size } = await stat(opts.path);
  const boundary = `arctic-${randomUUID()}`;
  const fields = Object.entries(opts.fields)
    .map(([name, value]) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`)
    .join("");
  const head = Buffer.from(
    `${fields}--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${basename(opts.path)}"\r\n` +
      `Content-Type: ${opts.contentType}\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  const target = new URL(url);
  const send = target.protocol === "https:" ? httpsRequest : httpRequest;

  return new Promise((resolve, reject) => {
    const file = createReadStream(opts.path);
    let answered = false;
    const fail = (err: Error) => {
      clearTimeout(timer);
      file.destroy();
      reject(answered ? new AnswerCutError(err.message) : err);
    };
    const req = send(
      target,
      {
        method: "POST",
        headers: {
          ...opts.headers,
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "Content-Length": String(head.length + size + tail.length),
        },
      },
      (res) => {
        answered = true;
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("error", fail);
        res.on("end", () => {
          clearTimeout(timer);
          file.destroy();
          resolve({
            status: res.statusCode ?? 0,
            contentType: res.headers["content-type"] ?? "",
            retryAfter: res.headers["retry-after"] ?? null,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    const timer = setTimeout(() => {
      const err = new Error(`no answer within ${Math.round(opts.timeoutMs / 1000)}s`);
      err.name = "TimeoutError";
      req.destroy(err);
    }, opts.timeoutMs);
    req.on("error", fail);
    file.on("error", (err) => req.destroy(err));
    req.write(head);
    file.on("end", () => req.end(tail));
    file.pipe(req, { end: false });
  });
}
