/**
 * One file out of a zip, in memory: so `foxden cloud` can unpack the
 * Terraform release it downloaded without `unzip` being installed on the
 * operator's machine (a minimal Linux desktop has none). It reads exactly what
 * a HashiCorp release zip is: a central directory, entries stored or
 * deflated, no zip64, no encryption. Anything else is refused rather than
 * guessed at, and every entry's CRC-32 and size are checked after inflating.
 *
 * The archive's own SHA-256 is checked against a pin before this runs
 * (`terraform.ts`); this file only has to be correct, not suspicious.
 */
import { inflateRawSync } from "node:zlib";

export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipError";
  }
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

let table: Uint32Array | null = null;

/** The CRC-32 every zip entry carries (IEEE 802.3, reflected). */
export function crc32(bytes: Uint8Array): number {
  if (table === null) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let zed = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) zed = table[(zed ^ bytes[i]!) & 0xff]! ^ (zed >>> 8);
  return (zed ^ 0xffffffff) >>> 0;
}

/** The bytes of the entry named `name` (exact, at the archive's root). */
export function extractEntry(zip: Uint8Array, name: string): Uint8Array {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  // The end-of-central-directory record sits in the last 22 + 65535 bytes.
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (view.getUint32(i, true) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipError("not a zip archive (no end-of-central-directory record)");
  const entries = view.getUint16(eocd + 10, true);
  const dirSize = view.getUint32(eocd + 12, true);
  const dirOffset = view.getUint32(eocd + 16, true);
  if (dirOffset === 0xffffffff || dirSize === 0xffffffff) throw new ZipError("zip64 archives are not supported");
  if (dirOffset + dirSize > zip.length) throw new ZipError("the central directory runs past the end of the archive");

  const decoder = new TextDecoder();
  let at = dirOffset;
  for (let e = 0; e < entries; e++) {
    if (at + 46 > zip.length || view.getUint32(at, true) !== CENTRAL) throw new ZipError("corrupt central directory");
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const zed = view.getUint32(at + 16, true);
    const compressed = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    const localOffset = view.getUint32(at + 42, true);
    const entryName = decoder.decode(zip.subarray(at + 46, at + 46 + nameLen));
    at += 46 + nameLen + extraLen + commentLen;
    if (entryName !== name) continue;

    if (flags & 0x1) throw new ZipError(`${name} is encrypted`);
    if (compressed === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) throw new ZipError("zip64 entries are not supported");
    if (localOffset + 30 > zip.length || view.getUint32(localOffset, true) !== LOCAL) throw new ZipError(`corrupt local header for ${name}`);
    const start = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
    if (start + compressed > zip.length) throw new ZipError(`${name} runs past the end of the archive`);
    const data = zip.subarray(start, start + compressed);
    let out: Uint8Array;
    if (method === 0) out = data;
    else if (method === 8) out = new Uint8Array(inflateRawSync(data));
    else throw new ZipError(`${name} uses compression method ${method}, which is not supported`);
    if (out.length !== size) throw new ZipError(`${name} inflated to ${out.length} bytes, the archive says ${size}`);
    if (crc32(out) !== zed) throw new ZipError(`${name} failed its CRC-32 check`);
    return out;
  }
  throw new ZipError(`the archive has no entry named ${name}`);
}
