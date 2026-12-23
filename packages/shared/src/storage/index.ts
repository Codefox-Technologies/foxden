import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { link, mkdir, open, readFile, rm, access, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";

/**
 * Write-once object storage on the local filesystem. The root is a function so
 * each product reads its env lazily. A product never builds this itself: it
 * calls `productObjectStore` (`product.ts`), which keeps its bytes in Library
 * whenever the box links it there and uses this only standalone.
 */

export class ObjectExistsError extends Error {
  constructor(key: string) {
    super(`object already exists: ${key}`);
    this.name = "ObjectExistsError";
  }
}

const KEY_RE = /^[a-zA-Z0-9_\-./]+$/;

export function createObjectStore(storageDir: () => string) {
  function resolveKey(key: string): string {
    if (!KEY_RE.test(key) || key.includes("..")) {
      throw new Error(`invalid key: ${key}`);
    }
    return join(storageDir(), key);
  }

  async function putObject(key: string, bytes: Buffer): Promise<void> {
    const path = resolveKey(key);
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.tmp-${randomBytes(6).toString("hex")}`;
    const fh = await open(tmp, "wx");
    try {
      try {
        await fh.writeFile(bytes);
        await fh.sync(); // bytes durable before the name exists — no torn object survives a crash
      } finally {
        await fh.close();
      }
      await link(tmp, path); // write-once: link(2) fails EEXIST; rename would overwrite
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new ObjectExistsError(key);
      throw err;
    } finally {
      await rm(tmp, { force: true }); // a write that failed (a full disk) leaves no tmp orphan either
    }
    // The file's bytes are durable (fh.sync above), but the directory entry
    // created by link(2) is not until the DIRECTORY is fsynced — without this
    // a crash can forget the object's name while its inode survives.
    const d = await open(dirname(path), "r");
    try {
      await d.sync();
    } finally {
      await d.close();
    }
  }

  async function getObject(key: string): Promise<Buffer> {
    return readFile(resolveKey(key));
  }

  /** Remove an object; a missing key is a no-op (rm force). */
  async function deleteObject(key: string): Promise<void> {
    await rm(resolveKey(key), { force: true });
  }

  async function objectExists(key: string): Promise<boolean> {
    try {
      await access(resolveKey(key));
      return true;
    } catch {
      return false;
    }
  }

  /** Stream an object's bytes as a web ReadableStream; caller owns error handling. */
  function getObjectStream(key: string): ReadableStream<Uint8Array> {
    return Readable.toWeb(createReadStream(resolveKey(key))) as ReadableStream<Uint8Array>;
  }

  /** Byte length of an object, or null when it does not exist. */
  async function objectSize(key: string): Promise<number | null> {
    try {
      return (await stat(resolveKey(key))).size;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }

  /** Read the first `bytes` bytes of an object (fewer if it is shorter) without loading the rest. */
  async function readObjectHead(key: string, bytes: number): Promise<Buffer> {
    const fh = await open(resolveKey(key), "r");
    try {
      const buf = Buffer.alloc(bytes);
      let offset = 0;
      while (offset < bytes) {
        const { bytesRead } = await fh.read(buf, offset, bytes - offset, offset);
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      return buf.subarray(0, offset);
    } finally {
      await fh.close();
    }
  }

  /** Streamed concat of `partKeys` into `destKey`, as durable as putObject. Returns bytes written. */
  async function assembleObject(partKeys: string[], destKey: string): Promise<number> {
    const partPaths = partKeys.map(resolveKey); // validate every key before touching disk
    const path = resolveKey(destKey);
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.tmp-${randomBytes(6).toString("hex")}`;
    const fh = await open(tmp, "wx");
    let total = 0;
    try {
      try {
        for (const partPath of partPaths) {
          for await (const chunk of createReadStream(partPath)) {
            const buf = chunk as Buffer;
            let written = 0;
            while (written < buf.length) {
              // write(2) may write short (ENOSPC, signals) — an unchecked short
              // write is silent corruption, which this module exists to prevent.
              const { bytesWritten } = await fh.write(buf, written, buf.length - written);
              written += bytesWritten;
            }
            total += buf.length;
          }
        }
        await fh.sync(); // bytes durable before the name exists — no torn object survives a crash
      } finally {
        await fh.close();
      }
    } catch (err) {
      await rm(tmp, { force: true }); // a failed assembly leaves no tmp orphan
      throw err;
    }
    try {
      await link(tmp, path); // write-once: link(2) fails EEXIST; rename would overwrite
    } catch (err) {
      await rm(tmp, { force: true });
      if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new ObjectExistsError(destKey);
      throw err;
    }
    await rm(tmp, { force: true });
    // Same as putObject: the directory entry from link(2) is not durable until
    // the DIRECTORY is fsynced.
    const d = await open(dirname(path), "r");
    try {
      await d.sync();
    } finally {
      await d.close();
    }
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
  };
}

/** What every product's store offers, wherever its bytes live (`library.ts`, `product.ts`). */
export type ObjectStore = ReturnType<typeof createObjectStore>;
