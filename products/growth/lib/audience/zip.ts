import { inflateRawSync } from "node:zlib";

/**
 * The sizes a zip claims are whatever its writer wrote, so the whole is held to `budget` bytes once inflated. ZIP64,
 * encryption and other methods are refused.
 */

export class ZipRefused extends Error {
  readonly tooLarge: boolean;
  constructor(message: string, tooLarge = false) {
    super(message);
    this.tooLarge = tooLarge;
  }
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

export function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

export function csvEntries(zip: Buffer, budget: number): Array<{ name: string; bytes: Buffer }> {
  return zipEntries(zip, budget, { want: (base) => /\.csv$/i.test(base), what: "the CSV files" });
}

/** At most `limit` of them: the rest are never inflated. */
export function zipEntries(zip: Buffer, budget: number, opts: { want: (base: string) => boolean; what: string; limit?: number }): Array<{ name: string; bytes: Buffer }> {
  const { want, what, limit = Infinity } = opts;
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (zip.readUInt32LE(i) === EOCD) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new ZipRefused("The zip could not be read: it has no table of contents.");
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  if (count === 0xffff || at === 0xffffffff) throw new ZipRefused(`The zip is in a format too large to read here (ZIP64): unzip it and upload ${what}.`);

  const out: Array<{ name: string; bytes: Buffer }> = [];
  let used = 0;
  for (let n = 0; n < count && out.length < limit; n++) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== CENTRAL) throw new ZipRefused("The zip could not be read: its table of contents is damaged.");
    const flags = zip.readUInt16LE(at + 8);
    const method = zip.readUInt16LE(at + 10);
    const compressed = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    at += 46 + nameLength + extraLength + commentLength;

    const base = name.split("/").pop() ?? "";
    if (name.endsWith("/") || name.startsWith("__MACOSX/") || base.startsWith("._") || !want(base)) continue;
    if (flags & 0x1) throw new ZipRefused(`The zip is password protected: unzip it and upload ${what}.`);
    if (local + 30 > zip.length || zip.readUInt32LE(local) !== LOCAL) throw new ZipRefused("The zip could not be read: an entry is damaged.");
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + compressed);
    const left = budget - used;
    let bytes: Buffer;
    if (method === 0) {
      if (data.length > left) throw new ZipRefused("The files in the zip are larger than an import takes.", true);
      bytes = Buffer.from(data);
    } else if (method === 8) {
      try {
        bytes = inflateRawSync(data, { maxOutputLength: Math.max(1, left) });
      } catch (err) {
        if (err instanceof RangeError) throw new ZipRefused("The files in the zip are larger than an import takes.", true);
        throw new ZipRefused("The zip could not be read: an entry is damaged.");
      }
    } else {
      throw new ZipRefused(`The zip uses a kind of compression this cannot read: unzip it and upload ${what}.`);
    }
    if (size !== bytes.length && method === 8 && size !== 0) throw new ZipRefused("The zip could not be read: an entry is damaged.");
    used += bytes.length;
    out.push({ name: base, bytes });
  }
  return out;
}
