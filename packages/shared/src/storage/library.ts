/**
 * A product's object store, kept in Library. The same surface as the
 * local store (`createObjectStore`), so a product's call sites do not change: only where the bytes live does.
 *
 * - Write-once, as before: a key already in Library (or still in the product's old local directory) is
 *   `ObjectExistsError`.
 * - Reads fall back to the product's old local directory for a key Library does not have, so every file written
 *   before the switch still opens. Each product's `scripts/move-files-to-library.ts` (`move-to-library.ts`) moves
 *   them up and empties the old directory; after it, the fallback is never taken.
 * - A failure to reach Library is an error, never a silent local write: Library is the one record, and a byte
 *   kept anywhere else is a byte nobody backs up.
 */

import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import type { AppId } from "../contracts/events.ts";
import { objectPath, signObjectRequest, isObjectKey, type ObjectMethod } from "./library-wire.ts";
import { ObjectExistsError, type ObjectStore } from "./index.ts";

/** Long enough for a large signed PDF over a slow link; a hung Library still fails the request. */
export const LIBRARY_OBJECT_TIMEOUT_MS = 120_000;

export interface LibraryObjectStoreOptions {
  app: AppId;
  /** Library's origin, exactly (no path). */
  origin: string;
  /** The product's `files:<app>` link secret. */
  secret: string;
  /** The product's own pre-Library store, read for keys Library has not got yet. */
  legacy?: ObjectStore | null;
  fetchImpl?: typeof fetch;
}

/** Thrown for anything Library answered other than the object or its absence. */
export class LibraryObjectError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`library object store: ${status} ${code}`);
    this.name = "LibraryObjectError";
  }
}

function notFound(key: string): NodeJS.ErrnoException {
  const err = new Error(`ENOENT: no such object in library: ${key}`) as NodeJS.ErrnoException;
  err.code = "ENOENT";
  return err;
}

async function errorCode(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    return typeof body.error === "string" && /^[a-z_]{1,40}$/.test(body.error) ? body.error : "http_error";
  } catch {
    return "http_error";
  }
}

/** The store, plus what only Library can answer: the hash of the bytes it holds under a key. */
export type LibraryObjectStore = ObjectStore & {
  /** The SHA-256 of the object's bytes as Library holds them (its ETag), or null when it has none. */
  objectHash(key: string): Promise<string | null>;
};

export function createLibraryObjectStore(options: LibraryObjectStoreOptions): LibraryObjectStore {
  const { app, secret, legacy = null, fetchImpl = fetch } = options;
  const origin = new URL(options.origin).origin;

  function checkKey(key: string): void {
    if (!isObjectKey(key)) throw new Error(`invalid key: ${key}`);
  }

  async function call(
    method: ObjectMethod,
    key: string,
    init: { body?: BodyInit; contentSha256?: string; headers?: Record<string, string> } = {},
  ): Promise<Response> {
    checkKey(key);
    const path = objectPath(key);
    const headers = {
      ...signObjectRequest({ app, method, path, secret, contentSha256: init.contentSha256 }),
      ...init.headers,
    };
    return fetchImpl(origin + path, {
      method,
      headers,
      body: init.body,
      cache: "no-store",
      // The origin is pinned; a redirect would take the signature elsewhere.
      redirect: "error",
      signal: AbortSignal.timeout(LIBRARY_OBJECT_TIMEOUT_MS),
      ...(init.body instanceof ReadableStream ? { duplex: "half" } : {}),
    } as RequestInit);
  }

  async function headResponse(key: string): Promise<Response | null> {
    const res = await call("HEAD", key);
    if (res.status === 404) return null;
    if (!res.ok) throw new LibraryObjectError(res.status, "http_error");
    return res;
  }

  async function head(key: string): Promise<number | null> {
    const res = await headResponse(key);
    // Library states the size in x-object-size, which a Next.js 16.4.5 server still sends; content-length is what
    // a Library built before that answers with.
    return res ? Number(res.headers.get("x-object-size") ?? res.headers.get("content-length") ?? 0) : null;
  }

  async function objectHash(key: string): Promise<string | null> {
    const res = await headResponse(key);
    const etag = res?.headers.get("etag")?.replace(/^W\//, "").replace(/"/g, "") ?? "";
    if (!res) return null;
    if (!/^[0-9a-f]{64}$/.test(etag)) throw new LibraryObjectError(res.status, "no_hash");
    return etag;
  }

  async function putStream(key: string, sha: string, size: number, body: BodyInit): Promise<void> {
    if (legacy && (await legacy.objectExists(key))) throw new ObjectExistsError(key);
    const res = await call("PUT", key, {
      body,
      contentSha256: sha,
      headers: { "content-type": "application/octet-stream", "content-length": String(size) },
    });
    if (res.status === 409) throw new ObjectExistsError(key);
    if (!res.ok) throw new LibraryObjectError(res.status, await errorCode(res));
  }

  async function putObject(key: string, bytes: Buffer): Promise<void> {
    const sha = createHash("sha256").update(bytes).digest("hex");
    await putStream(key, sha, bytes.byteLength, new Uint8Array(bytes));
  }

  async function getResponse(key: string, range?: string): Promise<Response | null> {
    const res = await call("GET", key, range ? { headers: { range } } : {});
    if (res.status === 404) return null;
    if (!res.ok && res.status !== 206) throw new LibraryObjectError(res.status, await errorCode(res));
    return res;
  }

  async function getObject(key: string): Promise<Buffer> {
    const res = await getResponse(key);
    if (res) return Buffer.from(await res.arrayBuffer());
    if (legacy) return legacy.getObject(key);
    throw notFound(key);
  }

  async function deleteObject(key: string): Promise<void> {
    const res = await call("DELETE", key);
    if (!res.ok && res.status !== 404) throw new LibraryObjectError(res.status, await errorCode(res));
    if (legacy) await legacy.deleteObject(key);
  }

  async function objectExists(key: string): Promise<boolean> {
    if ((await head(key)) !== null) return true;
    return legacy ? legacy.objectExists(key) : false;
  }

  /** Lazy, like the local store's: nothing is fetched until the stream is read. */
  function getObjectStream(key: string): ReadableStream<Uint8Array> {
    checkKey(key);
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (!reader) {
          const res = await getResponse(key);
          const source = res?.body ?? (legacy ? legacy.getObjectStream(key) : null);
          if (!source) throw notFound(key);
          reader = source.getReader();
        }
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      },
      async cancel(reason) {
        await reader?.cancel(reason);
      },
    });
  }

  async function objectSize(key: string): Promise<number | null> {
    const size = await head(key);
    if (size !== null) return size;
    return legacy ? legacy.objectSize(key) : null;
  }

  async function readObjectHead(key: string, bytes: number): Promise<Buffer> {
    if (bytes <= 0) return Buffer.alloc(0);
    const res = await getResponse(key, `bytes=0-${bytes - 1}`);
    if (!res) {
      if (legacy) return legacy.readObjectHead(key, bytes);
      throw notFound(key);
    }
    return Buffer.from(await res.arrayBuffer()).subarray(0, bytes);
  }

  /**
   * The parts are read twice: once to hash (the hash is signed, and Library checks the bytes against it), once
   * to send. Neither pass holds more than one chunk in memory.
   */
  async function assembleObject(partKeys: string[], destKey: string): Promise<number> {
    partKeys.forEach(checkKey);
    checkKey(destKey);
    const hash = createHash("sha256");
    let total = 0;
    for (const part of partKeys) {
      for await (const chunk of Readable.fromWeb(getObjectStream(part) as never)) {
        hash.update(chunk as Buffer);
        total += (chunk as Buffer).length;
      }
    }
    const parts = partKeys.slice();
    let current: ReadableStreamDefaultReader<Uint8Array> | null = null;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        for (;;) {
          if (!current) {
            const next = parts.shift();
            if (next === undefined) return controller.close();
            current = getObjectStream(next).getReader();
          }
          const { done, value } = await current.read();
          if (!done) return controller.enqueue(value);
          current = null;
        }
      },
    });
    await putStream(destKey, hash.digest("hex"), total, body);
    return total;
  }

  return {
    putObject,
    getObject,
    deleteObject,
    objectExists,
    getObjectStream,
    objectSize,
    readObjectHead,
    assembleObject,
    objectHash,
  };
}
