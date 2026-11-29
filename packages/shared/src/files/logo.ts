import { createHash } from "node:crypto";

/**
 * An organisation's logo, checked the same way everywhere it is uploaded: Corsac's signing pages, Library's
 * rooms and PDFs, Arctic's workspace and bot tile, Culpeo's chat mark, Fennec's printed quote. Five products had
 * five checks with five limits and three ways of deciding what a file is (its bytes, `file-type`, or the type a
 * `data:` URL claims). Here the type is always read from the bytes, never from a name, a header or a URL.
 *
 * **Raster only.** An SVG is a document that can carry script and external references, and a logo is served to
 * people who never signed in, drawn into PDFs and into a live video tile. {@link sniffImageType} names one so a
 * caller can say why it was refused; no rule here accepts it.
 *
 * **Limits are each product's, as options.** A logo drawn at 24 to 40 CSS pixels and inlined into every page
 * (Arctic's workspace mark, Culpeo's chat mark) is capped at 256 KB for page weight; a logo stored once and drawn
 * on a document (Corsac, the default here) at 512 KB; an operator setting where there is one (Library). The default,
 * {@link LOGO_MAX_BYTES}, is the largest any upload in the suite allowed before this file: a 4x raster of the
 * largest placement fits in it many times over.
 */

/** The default cap, in bytes of decoded image data. */
export const LOGO_MAX_BYTES = 512 * 1024;

export type RasterLogoType = "image/png" | "image/jpeg" | "image/webp";
export const RASTER_LOGO_TYPES: readonly RasterLogoType[] = ["image/png", "image/jpeg", "image/webp"];

/** The image's real type from its first bytes: a raster type, `image/svg+xml`, or null for anything else. */
export function sniffImageType(bytes: Uint8Array): RasterLogoType | "image/svg+xml" | null {
  const at = (i: number, ...b: number[]) => b.every((v, j) => bytes[i + j] === v);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 256)).replace(/^﻿/, "").trimStart().toLowerCase();
  if (head.startsWith("<svg") || head.startsWith("<?xml")) return "image/svg+xml";
  return null;
}

const u16 = (b: Uint8Array, i: number) => (b[i]! << 8) | b[i + 1]!;
const u32 = (b: Uint8Array, i: number) => ((b[i]! << 24) >>> 0) + (b[i + 1]! << 16) + (b[i + 2]! << 8) + b[i + 3]!;

function pngSize(b: Uint8Array): { width: number; height: number } | null {
  // Signature, then the IHDR chunk: length(4) "IHDR" width(4) height(4).
  if (b.length < 24 || String.fromCharCode(b[12]!, b[13]!, b[14]!, b[15]!) !== "IHDR") return null;
  return { width: u32(b, 16), height: u32(b, 20) };
}

function jpegSize(b: Uint8Array): { width: number; height: number } | null {
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1]!;
    if (marker === 0xff) {
      i++; // fill byte
      continue;
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      i += 2; // markers with no length
      continue;
    }
    const len = u16(b, i + 2);
    // SOF0..SOF15 except DHT (c4), JPG (c8) and DAC (cc) carry the frame size.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (i + 9 > b.length) return null;
      return { height: u16(b, i + 5), width: u16(b, i + 7) };
    }
    if (marker === 0xda) return null; // start of scan before any frame header
    i += 2 + len;
  }
  return null;
}

/** A PNG's or a JPEG's pixel size from its header, or null when it cannot be read (or the type has no reader here). */
export function imageSize(bytes: Uint8Array, type: RasterLogoType): { width: number; height: number } | null {
  const size = type === "image/png" ? pngSize(bytes) : type === "image/jpeg" ? jpegSize(bytes) : null;
  return size && size.width > 0 && size.height > 0 ? size : null;
}

export interface LogoRules {
  /** The types accepted. Default: PNG, JPEG and WebP. */
  types?: readonly RasterLogoType[];
  /** Default {@link LOGO_MAX_BYTES}. */
  maxBytes?: number;
  /** Pixels on each side. Read from PNG and JPEG headers only, so a rule with sides may not accept WebP. */
  minSide?: number;
  maxSide?: number;
}

export type LogoChecked =
  | { ok: true; type: RasterLogoType; bytes: number; width: number | null; height: number | null; sha256: string }
  | { ok: false; reason: "empty" }
  | { ok: false; reason: "too_large"; maxBytes: number }
  /** `found` is what the bytes are, when they are something: an SVG is named so a refusal can say so. */
  | { ok: false; reason: "type"; found: RasterLogoType | "image/svg+xml" | null; types: readonly RasterLogoType[] }
  | { ok: false; reason: "unreadable" }
  | { ok: false; reason: "too_small"; minSide: number }
  | { ok: false; reason: "too_big"; maxSide: number };

/** Check a logo's bytes against a product's rules. Nothing is re-encoded: the bytes stored are the bytes checked. */
export function checkLogo(bytes: Uint8Array, rules: LogoRules = {}): LogoChecked {
  const types = rules.types ?? RASTER_LOGO_TYPES;
  const maxBytes = rules.maxBytes ?? LOGO_MAX_BYTES;
  const sides = rules.minSide !== undefined || rules.maxSide !== undefined;
  if (sides && types.includes("image/webp")) throw new TypeError("checkLogo: side limits are read from PNG and JPEG only");
  if (bytes.length === 0) return { ok: false, reason: "empty" };
  if (bytes.length > maxBytes) return { ok: false, reason: "too_large", maxBytes };
  const found = sniffImageType(bytes);
  const type = types.find((t) => t === found);
  if (!type) return { ok: false, reason: "type", found, types };
  let width: number | null = null;
  let height: number | null = null;
  if (sides) {
    const size = imageSize(bytes, type);
    if (!size) return { ok: false, reason: "unreadable" };
    ({ width, height } = size);
    if (rules.minSide !== undefined && (width < rules.minSide || height < rules.minSide)) return { ok: false, reason: "too_small", minSide: rules.minSide };
    if (rules.maxSide !== undefined && (width > rules.maxSide || height > rules.maxSide)) return { ok: false, reason: "too_big", maxSide: rules.maxSide };
  }
  return { ok: true, type, bytes: bytes.length, width, height, sha256: createHash("sha256").update(bytes).digest("hex") };
}

/**
 * A base64 `data:` URL's claimed type and its decoded bytes, or null when it is not one. The claimed type is only
 * a claim: {@link checkLogo} reads the bytes.
 */
export function parseDataUrl(value: string): { claimed: string; bytes: Uint8Array } | null {
  const match = /^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]+=*)$/i.exec(value.trim());
  if (!match) return null;
  return { claimed: match[1]!.toLowerCase(), bytes: new Uint8Array(Buffer.from(match[2]!, "base64")) };
}

/** The logo as a `data:` URL labelled with the type its bytes are. */
export function logoDataUrl(bytes: Uint8Array, type: RasterLogoType): string {
  return `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;
}
