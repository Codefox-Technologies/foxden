import { constants, crc32, deflateRawSync } from "node:zlib";

/**
 * A ZIP of the given parts, each deflated by Node's own zlib, for the
 * office-file tests' bombs. A bomb is tens of megabytes that
 * deflate to a few kilobytes, and JSZip's JavaScript deflate at level 9 took
 * seconds to squeeze each one, most of those tests' time. zlib's default level
 * packs them as small, natively. `runs` says every part is one byte repeated
 * (a bomb of spaces): run-length coding packs that as small again, at memory
 * speed. A plain ZIP, as JSZip writes one: a local header and the data for
 * each part in order, the central directory, then the end record with an
 * optional comment. The readers under test take it as they take JSZip's.
 */
export function deflatedZip(parts: Record<string, string | Uint8Array>, opts: { comment?: string; runs?: boolean } = {}): Buffer {
  const out: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(parts)) {
    const fileName = Buffer.from(name, "utf8");
    const data = typeof content === "string" ? Buffer.from(content, "utf8") : Buffer.from(content);
    const packed = deflateRawSync(data, opts.runs ? { level: 9, strategy: constants.Z_RLE } : {});
    const head = (signature: number, size: number) => {
      const b = Buffer.alloc(size);
      b.writeUInt32LE(signature, 0);
      return b;
    };
    const local = head(0x04034b50, 30);
    local.writeUInt16LE(20, 4); // version needed: 2.0, deflate
    local.writeUInt16LE(/^[\x20-\x7e]*$/.test(name) ? 0 : 0x0800, 6); // a name past ASCII is marked UTF-8
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(0, 10); // time
    local.writeUInt16LE(0x21, 12); // date: 1980-01-01
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(fileName.length, 26);
    local.writeUInt16LE(0, 28);
    const central = head(0x02014b50, 46);
    central.writeUInt16LE(20, 4); // made by
    local.copy(central, 6, 4, 30); // needed, flags, method, time, date, checksum, sizes, name length, extra length
    // comment length, disk, internal and external attributes: 0
    central.writeUInt32LE(offset, 42);
    out.push(local, fileName, packed);
    directory.push(central, fileName);
    offset += local.length + fileName.length + packed.length;
  }
  const dir = Buffer.concat(directory);
  const comment = Buffer.from(opts.comment ?? "", "utf8");
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(parts).length, 8);
  end.writeUInt16LE(Object.keys(parts).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(comment.length, 20);
  return Buffer.concat([...out, dir, end, comment]);
}
