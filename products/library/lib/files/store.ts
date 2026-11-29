/**
 * The file store (design §5.1, §15.1, §15.3): every file's bytes once, under the SHA-256 of the bytes.
 * A directory on a volume by default; any S3-compatible bucket when the operator sets the four S3 keys
 * (`s3Config`). Nothing here knows about rows: `lib/files/blobs.ts` is how bytes and rows meet.
 *
 * Bytes before references (§15.3 rule 1). A write is two steps, so a row can never name bytes that are
 * not whole:
 *
 * 1. `stage` streams the bytes into a private file under `<dir>/staging/`, hashing and counting them as
 *    they arrive and refusing past `maxBytes`, then flushes it to disk and verifies it: the file read
 *    back hashes to the same digest, and to `expectHash` when the caller knows it.
 * 2. `Staged.place` puts the verified bytes under their hash: a rename on the volume (atomic, on the same
 *    filesystem, and harmless when the same bytes are already there), or one PUT to the bucket signed
 *    over the bytes' SHA-256, so the bucket itself refuses anything else and the object appears whole
 *    or not at all.
 *
 * Reads stream, and take a byte range (video seeking, PDF.js). Layout, the same in both stores, so a
 * copy of one is a copy of the other: `blobs/<first two hex>/<hash>`.
 */
import { createHash, createHmac, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, readdir, rename, rm, stat, unlink } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { env, s3Config } from "@/lib/config/env";

export const HASH = /^[0-9a-f]{64}$/;

export interface ByteRange {
  /** Inclusive, both ends, as HTTP ranges are. */
  start: number;
  end: number;
}

export interface Staged {
  hash: string;
  size: number;
  /** The verified bytes on local disk, until `discard` (for sniffing their type). */
  path: string;
  /** Puts the bytes in the store under their hash. Idempotent. */
  place(): Promise<void>;
  /** Removes the staged copy; safe to call twice, and after `place`. */
  discard(): Promise<void>;
}

export interface BlobStore {
  readonly kind: "volume" | "s3";
  stage(body: AsyncIterable<Uint8Array>, opts: { maxBytes: number; expectHash?: string }): Promise<Staged>;
  /** The size of the bytes under the hash, or null when there are none. */
  size(hash: string): Promise<number | null>;
  read(hash: string, range?: ByteRange): Promise<Readable>;
  /** Deletes the bytes; nothing there is not an error. Only the sweeper calls it. */
  delete(hash: string): Promise<void>;
  /** Every hash the store holds. */
  list(): AsyncIterable<string>;
  /** Removes staged files a crash left behind, older than `olderThanMs`; returns how many. */
  cleanStaging(olderThanMs: number): Promise<number>;
}

/** The bytes were refused before anything was kept. */
export class StoreRefusal extends Error {
  constructor(
    readonly reason: "too-large" | "empty" | "hash-mismatch",
    message: string,
  ) {
    super(message);
  }
}

const keyOf = (hash: string) => {
  if (!HASH.test(hash)) throw new Error(`not a blob hash: ${hash}`);
  return `blobs/${hash.slice(0, 2)}/${hash}`;
};

const sha256File = async (file: string) => {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(file)) h.update(chunk as Buffer);
  return h.digest("hex");
};

/** Streams `body` into a new file under `dir/staging`, hashing as it goes; flushed and verified before it returns. */
async function stageInto(dir: string, body: AsyncIterable<Uint8Array>, opts: { maxBytes: number; expectHash?: string }): Promise<{ hash: string; size: number; path: string }> {
  const staging = path.join(dir, "staging");
  await mkdir(staging, { recursive: true });
  const file = path.join(staging, randomUUID());
  const digest = createHash("sha256");
  let size = 0;
  try {
    await pipeline(
      Readable.from(body),
      async function* (source: AsyncIterable<Uint8Array>) {
        for await (const chunk of source) {
          size += chunk.byteLength;
          if (size > opts.maxBytes) throw new StoreRefusal("too-large", `The file is over ${Math.floor(opts.maxBytes / 1024 / 1024)} MB, the most one version holds.`);
          digest.update(chunk);
          yield chunk;
        }
      },
      createWriteStream(file, { flags: "wx" }),
    );
    if (size === 0) throw new StoreRefusal("empty", "The file is empty.");
    const handle = await open(file, "r");
    await handle.sync();
    await handle.close();
    const hash = digest.digest("hex");
    // Verified: what is on disk is what was hashed, and what the sender said it would be.
    if ((await stat(file)).size !== size || (await sha256File(file)) !== hash) throw new Error("file store: the staged bytes did not read back as written");
    if (opts.expectHash && opts.expectHash !== hash) throw new StoreRefusal("hash-mismatch", "The file's bytes do not match the hash it was sent with.");
    return { hash, size, path: file };
  } catch (e) {
    await rm(file, { force: true });
    throw e;
  }
}

async function cleanStagingIn(dir: string, olderThanMs: number): Promise<number> {
  const staging = path.join(dir, "staging");
  let removed = 0;
  for (const name of await readdir(staging).catch(() => [] as string[])) {
    const file = path.join(staging, name);
    const st = await stat(file).catch(() => null);
    if (st && Date.now() - st.mtimeMs > olderThanMs) {
      await rm(file, { force: true });
      removed++;
    }
  }
  return removed;
}

async function fsyncDir(dir: string): Promise<void> {
  const handle = await open(dir, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** The store on a volume: `root/blobs/ab/<hash>`, staged in `root/staging`, on one filesystem so a rename is atomic. */
export function volumeStore(root: string): BlobStore {
  const fileOf = (hash: string) => path.join(root, keyOf(hash));
  return {
    kind: "volume",
    async stage(body, opts) {
      const staged = await stageInto(root, body, opts);
      return {
        ...staged,
        async place() {
          const target = fileOf(staged.hash);
          await mkdir(path.dirname(target), { recursive: true });
          // Over the top of the same bytes when they are there already: the name is the content.
          await rename(staged.path, target).catch(async (e: NodeJS.ErrnoException) => {
            if (e.code === "ENOENT" && (await fileSize(target)) === staged.size) return; // placed already
            throw e;
          });
          await fsyncDir(path.dirname(target));
        },
        discard: () => rm(staged.path, { force: true }),
      };
    },
    size: (hash) => fileSize(fileOf(hash)),
    async read(hash, range) {
      const file = fileOf(hash);
      await stat(file); // a missing blob is an error here, not an empty stream
      return createReadStream(file, range ? { start: range.start, end: range.end } : {});
    },
    async delete(hash) {
      await unlink(fileOf(hash)).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== "ENOENT") throw e;
      });
    },
    async *list() {
      const base = path.join(root, "blobs");
      for (const fan of (await readdir(base).catch(() => [] as string[])).sort()) {
        for (const name of (await readdir(path.join(base, fan)).catch(() => [] as string[])).sort()) if (HASH.test(name)) yield name;
      }
    },
    cleanStaging: (ms) => cleanStagingIn(root, ms),
  };
}

async function fileSize(file: string): Promise<number | null> {
  const st = await stat(file).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return null;
    throw e;
  });
  return st ? st.size : null;
}

// ---------------------------------------------------------------------------------------------
// S3: path-style requests signed with AWS Signature Version 4, over node:http(s) so a PUT carries its
// exact Content-Length (S3 refuses a chunked body without aws-chunked signing).

export interface S3Settings {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
}

const EMPTY_SHA256 = createHash("sha256").digest("hex");
const hmac = (key: Buffer | string, data: string) => createHmac("sha256", key).update(data).digest();
const rfc3986 = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

interface S3Request {
  method: "GET" | "PUT" | "HEAD" | "DELETE";
  key?: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  /** The payload's SHA-256 hex, signed, so the store refuses any other bytes. */
  payloadHash?: string;
  body?: Readable;
}

/** Signs and sends one request; resolves with the response once its head arrives. */
export function s3Send(s: S3Settings, req: S3Request, now = new Date()): Promise<http.IncomingMessage> {
  const base = new URL(s.endpoint);
  const prefix = base.pathname.replace(/\/+$/, "");
  const canonicalPath = `${prefix}/${rfc3986(s.bucket)}${req.key ? `/${req.key.split("/").map(rfc3986).join("/")}` : ""}`;
  const query = Object.entries(req.query ?? {})
    .map(([k, v]) => [rfc3986(k), rfc3986(v)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const day = amzDate.slice(0, 8);
  const payloadHash = req.payloadHash ?? EMPTY_SHA256;
  const headers: Record<string, string> = { ...req.headers, host: base.host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate };
  const signed = Object.keys(headers).map((h) => h.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v.trim()]));
  const canonical = [req.method, canonicalPath, query, signed.map((h) => `${h}:${lower[h]}\n`).join(""), signed.join(";"), payloadHash].join("\n");
  const scope = `${day}/${s.region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, createHash("sha256").update(canonical).digest("hex")].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${s.secretAccessKey}`, day), s.region), "s3"), "aws4_request");
  const signature = createHmac("sha256", key).update(toSign).digest("hex");
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${s.accessKeyId}/${scope}, SignedHeaders=${signed.join(";")}, Signature=${signature}`;

  const transport = base.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const r = transport.request(
      { protocol: base.protocol, hostname: base.hostname, port: base.port || undefined, method: req.method, path: `${canonicalPath}${query ? `?${query}` : ""}`, headers },
      resolve,
    );
    r.on("error", reject);
    if (req.body) req.body.on("error", (e) => r.destroy(e)).pipe(r);
    else r.end();
  });
}

async function drain(res: http.IncomingMessage): Promise<string> {
  let text = "";
  for await (const chunk of res) text += String(chunk);
  return text;
}

async function expectOk(res: http.IncomingMessage, what: string, ok: number[] = [200]): Promise<string> {
  const text = await drain(res);
  if (!ok.includes(res.statusCode ?? 0)) throw new Error(`file store (S3): ${what} answered ${res.statusCode}: ${text.slice(0, 300)}`);
  return text;
}

/** The store in a bucket. Uploads are staged under `spoolDir` while they are hashed, then sent whole. */
export function s3Store(s: S3Settings, spoolDir: string): BlobStore {
  return {
    kind: "s3",
    async stage(body, opts) {
      const staged = await stageInto(spoolDir, body, opts);
      return {
        ...staged,
        async place() {
          const res = await s3Send(s, {
            method: "PUT",
            key: keyOf(staged.hash),
            payloadHash: staged.hash,
            headers: { "content-length": String(staged.size), "content-type": "application/octet-stream" },
            // The staged file only: nothing here for the build to trace.
            body: createReadStream(/*turbopackIgnore: true*/ staged.path),
          });
          await expectOk(res, "storing a file");
        },
        discard: () => rm(staged.path, { force: true }),
      };
    },
    async size(hash) {
      const res = await s3Send(s, { method: "HEAD", key: keyOf(hash) });
      await drain(res);
      if (res.statusCode === 404) return null;
      if (res.statusCode !== 200) throw new Error(`file store (S3): looking for a file answered ${res.statusCode}`);
      return Number(res.headers["content-length"]);
    },
    async read(hash, range) {
      const res = await s3Send(s, { method: "GET", key: keyOf(hash), headers: range ? { range: `bytes=${range.start}-${range.end}` } : {} });
      if (res.statusCode !== 200 && res.statusCode !== 206) await expectOk(res, "reading a file");
      return res;
    },
    async delete(hash) {
      await expectOk(await s3Send(s, { method: "DELETE", key: keyOf(hash) }), "deleting a file", [200, 204, 404]);
    },
    async *list() {
      let token: string | undefined;
      do {
        const query: Record<string, string> = { "list-type": "2", prefix: "blobs/", ...(token ? { "continuation-token": token } : {}) };
        const xml = await expectOk(await s3Send(s, { method: "GET", query }), "listing files");
        for (const [, key] of xml.matchAll(/<Key>([^<]+)<\/Key>/g)) {
          const name = key!.split("/").pop()!;
          if (HASH.test(name)) yield name;
        }
        token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? xml.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/)?.[1] : undefined;
      } while (token);
    },
    cleanStaging: (ms) => cleanStagingIn(spoolDir, ms),
  };
}

let cached: BlobStore | undefined;

/** This install's store, from the environment: the bucket when the S3 keys are set, else the volume. */
export function blobStore(): BlobStore {
  if (cached) return cached;
  const dir = path.resolve(env().LIBRARY_FILES_DIR);
  const s3 = s3Config();
  return (cached = s3 ? s3Store(s3, dir) : volumeStore(dir));
}
