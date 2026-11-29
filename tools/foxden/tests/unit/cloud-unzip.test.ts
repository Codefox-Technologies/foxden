/**
 * The in-memory zip reader `foxden cloud` unpacks a Terraform release with —
 * checked against archives built here, byte by byte, so every refusal is a
 * real malformed shape rather than a fixture nobody can regenerate.
 */
import { describe, expect, test } from "bun:test";
import { crc32, extractEntry, ZipError } from "../../src/cloud/unzip.ts";
import { buildZip } from "../support/cloud-zip.ts";

const binary = new Uint8Array(4096).map((_, i) => (i * 31) % 251);

describe("crc32", () => {
  test("matches the published check value", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });
});

describe("extractEntry", () => {
  test("returns a deflated entry byte for byte, beside others", () => {
    const zip = buildZip([
      { name: "LICENSE.txt", data: new TextEncoder().encode("licence") },
      { name: "terraform", data: binary },
    ]);
    expect(extractEntry(zip, "terraform")).toEqual(binary);
  });

  test("returns a stored entry", () => {
    const zip = buildZip([{ name: "terraform", data: binary, method: 0 }]);
    expect(extractEntry(zip, "terraform")).toEqual(binary);
  });

  test("an entry the archive lacks is named in the refusal", () => {
    const zip = buildZip([{ name: "tofu", data: binary }]);
    expect(() => extractEntry(zip, "terraform")).toThrow(/no entry named terraform/);
  });

  test("bytes that are not a zip are refused", () => {
    expect(() => extractEntry(new TextEncoder().encode("<html>not found</html>".repeat(3)), "terraform")).toThrow(ZipError);
    expect(() => extractEntry(new Uint8Array(4), "terraform")).toThrow(ZipError);
  });

  test("a corrupted entry fails its checksum rather than being written", () => {
    const zip = buildZip([{ name: "terraform", data: binary, zedOverride: 0x12345678 }]);
    expect(() => extractEntry(zip, "terraform")).toThrow(/CRC-32/);
  });

  test("a size that disagrees with the inflated bytes is refused", () => {
    const zip = buildZip([{ name: "terraform", data: binary, sizeOverride: 10 }]);
    expect(() => extractEntry(zip, "terraform")).toThrow(/inflated to 4096 bytes/);
  });

  test("encrypted, zip64 and unknown-method entries are refused, not guessed", () => {
    expect(() => extractEntry(buildZip([{ name: "terraform", data: binary, flags: 1 }]), "terraform")).toThrow(/encrypted/);
    expect(() => extractEntry(buildZip([{ name: "terraform", data: binary }], { dirOffsetOverride: 0xffffffff }), "terraform")).toThrow(/zip64/);
    const zip = buildZip([{ name: "terraform", data: binary, method: 0 }]);
    // Rewrite the central directory's method to bzip2 (12).
    const view = new DataView(zip.buffer);
    const dir = view.getUint32(zip.length - 22 + 16, true);
    view.setUint16(dir + 10, 12, true);
    expect(() => extractEntry(zip, "terraform")).toThrow(/compression method 12/);
  });

  test("a central directory that points past the end is refused", () => {
    const zip = buildZip([{ name: "terraform", data: binary }], { dirOffsetOverride: 1_000_000 });
    expect(() => extractEntry(zip, "terraform")).toThrow(/past the end/);
  });
});
