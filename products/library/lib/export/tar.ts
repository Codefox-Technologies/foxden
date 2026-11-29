/**
 * The archive's container (design §5.5): a plain POSIX tar (ustar), written and read as a stream, so
 * neither side ever holds more than one entry's chunk in memory. Only what `library-export` archives use:
 * regular files with ASCII names of at most 100 characters (ids and hashes, `archive.ts`), no links,
 * no directories, no extensions. Each entry's SHA-256 is computed as it passes, for the manifest.
 */
import { createHash } from "node:crypto";
import type { Writable } from "node:stream";

const BLOCK = 512;
/** The largest size the 11 octal digits of a ustar header hold. */
const MAX_SIZE = 8 ** 11 - 1;
const NAME = /^[\x21-\x7e]{1,100}$/;

export interface Written {
  sha256: string;
  bytes: number;
}

function header(name: string, size: number, mtimeSeconds: number): Buffer {
  if (!NAME.test(name)) throw new Error(`tar: not an archive name: ${name}`);
  if (size > MAX_SIZE) throw new Error(`tar: ${name} is too large for one entry`);
  const h = Buffer.alloc(BLOCK);
  h.write(name, 0, "ascii");
  h.write("0000644\0", 100, "ascii");
  h.write("0000000\0", 108, "ascii");
  h.write("0000000\0", 116, "ascii");
  h.write(`${size.toString(8).padStart(11, "0")}\0`, 124, "ascii");
  h.write(`${mtimeSeconds.toString(8).padStart(11, "0")}\0`, 136, "ascii");
  h.write("        ", 148, "ascii");
  h.write("0", 156, "ascii");
  h.write("ustar\0" + "00", 257, "ascii");
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  return h;
}

const padding = (size: number) => (BLOCK - (size % BLOCK)) % BLOCK;

/**
 * Writes entries into `out`, waiting whenever it is full, so a slow reader slows the writer. With
 * `stallMs`, a reader that takes nothing for that long fails the archive rather than hold the writer.
 */
export class TarWriter {
  private readonly mtime = Math.floor(Date.now() / 1000);
  constructor(
    private readonly out: Writable,
    private readonly stallMs?: number,
  ) {}

  private async put(chunk: Uint8Array): Promise<void> {
    // A reader that goes away (a download cancelled) closes `out`: the writer stops rather than wait for ever.
    if (this.out.destroyed) throw new Error("tar: the archive's reader went away");
    if (this.out.write(chunk)) return;
    await new Promise<void>((resolve, reject) => {
      const done = (err?: Error) => {
        clearTimeout(stalled);
        this.out.off("drain", drained).off("close", closed).off("error", done);
        if (err) reject(err);
        else resolve();
      };
      const drained = () => done();
      const closed = () => done(new Error("tar: the archive's reader went away"));
      const stalled = this.stallMs === undefined ? undefined : setTimeout(() => done(new Error("tar: the archive's reader stopped reading")), this.stallMs);
      this.out.on("drain", drained).on("close", closed).on("error", done);
    });
  }

  /** One entry from bytes in hand. */
  async add(name: string, data: Buffer | string): Promise<Written> {
    const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    return this.addStream(name, bytes.length, [bytes]);
  }

  /** One entry streamed; `size` is its exact length, and anything else fails the archive. */
  async addStream(name: string, size: number, body: AsyncIterable<Uint8Array> | Iterable<Uint8Array>): Promise<Written> {
    await this.put(header(name, size, this.mtime));
    const hash = createHash("sha256");
    let bytes = 0;
    for await (const chunk of body) {
      bytes += chunk.byteLength;
      if (bytes > size) throw new Error(`tar: ${name} is longer than the ${size} bytes it was given`);
      hash.update(chunk);
      await this.put(chunk);
    }
    if (bytes !== size) throw new Error(`tar: ${name} is ${bytes} bytes, not ${size}`);
    if (padding(size)) await this.put(Buffer.alloc(padding(size)));
    return { sha256: hash.digest("hex"), bytes };
  }

  /** The two empty blocks that end a tar, then the end of `out`. */
  async finish(): Promise<void> {
    await this.put(Buffer.alloc(BLOCK * 2));
    this.out.end();
  }
}

export interface TarEntry {
  name: string;
  size: number;
  /** The entry's bytes; read it before asking for the next entry, or it is skipped. */
  body: AsyncIterable<Buffer>;
}

/** Reads exactly what is asked of an async source of chunks, keeping the remainder. */
class Bytes {
  private buf = Buffer.alloc(0);
  constructor(private readonly source: AsyncIterator<Uint8Array>) {}

  async take(n: number): Promise<Buffer | null> {
    while (this.buf.length < n) {
      const next = await this.source.next();
      if (next.done) return null;
      this.buf = Buffer.concat([this.buf, Buffer.from(next.value)]);
    }
    const out = this.buf.subarray(0, n);
    this.buf = this.buf.subarray(n);
    return out;
  }

  /** Discards `n` bytes without holding them. */
  async skip(n: number): Promise<boolean> {
    let left = n;
    while (left > 0) {
      if (this.buf.length === 0) {
        const next = await this.source.next();
        if (next.done) return false;
        this.buf = Buffer.from(next.value);
      }
      const k = Math.min(left, this.buf.length);
      this.buf = this.buf.subarray(k);
      left -= k;
    }
    return true;
  }

  async *stream(n: number, onChunk: (length: number) => void): AsyncGenerator<Buffer> {
    let left = n;
    while (left > 0) {
      if (this.buf.length === 0) {
        const next = await this.source.next();
        if (next.done) throw new Error("tar: the archive ends in the middle of an entry");
        this.buf = Buffer.from(next.value);
      }
      const chunk = this.buf.subarray(0, Math.min(left, this.buf.length));
      this.buf = this.buf.subarray(chunk.length);
      left -= chunk.length;
      onChunk(chunk.length);
      yield chunk;
    }
  }
}

function parseHeader(h: Buffer): { name: string; size: number } | null {
  if (h.every((b) => b === 0)) return null;
  const stored = parseInt(h.subarray(148, 156).toString("ascii").replace(/\0.*$/s, "").trim(), 8);
  const copy = Buffer.from(h);
  copy.fill(0x20, 148, 156);
  let sum = 0;
  for (const b of copy) sum += b;
  if (stored !== sum) throw new Error("tar: a header's checksum does not match: the archive is damaged");
  const type = String.fromCharCode(h[156]!);
  const name = h.subarray(0, 100).toString("ascii").replace(/\0.*$/s, "");
  if (type !== "0" && type !== "\0") throw new Error(`tar: ${name} is not a plain file, which no library-export archive holds`);
  const size = parseInt(h.subarray(124, 136).toString("ascii").replace(/\0.*$/s, "").trim(), 8);
  if (!NAME.test(name) || !Number.isSafeInteger(size) || size < 0) throw new Error("tar: a header is not one this format writes");
  return { name, size };
}

/** Each entry of a tar read from `source`, in order. Throws on a damaged or truncated archive. */
export async function* readTar(source: AsyncIterable<Uint8Array>): AsyncGenerator<TarEntry> {
  const bytes = new Bytes(source[Symbol.asyncIterator]());
  for (;;) {
    const h = await bytes.take(BLOCK);
    if (!h) throw new Error("tar: the archive ends without its closing blocks");
    const entry = parseHeader(h);
    if (!entry) return;
    let read = 0;
    const body = bytes.stream(entry.size, (n) => (read += n));
    yield { ...entry, body };
    // Whatever the reader left of the body is skipped, then the padding.
    await body.return(undefined);
    if (!(await bytes.skip(entry.size - read + padding(entry.size)))) throw new Error("tar: the archive ends in the middle of an entry");
  }
}
