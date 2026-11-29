/**
 * Upload type admission (spec §10). The default allowlist carries common
 * document/image/media types — never svg (script vector), executables or
 * html. A field's explicit `accept` (the `<input accept>` grammar: `.ext`,
 * exact mime, `type/*`) can extend it — svg only ever enters that way.
 */

export const DEFAULT_EXTENSIONS: ReadonlySet<string> = new Set([
  "jpg", "jpeg", "png", "webp", "gif", "heic", "heif",
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp",
  "txt", "md", "csv", "rtf", "zip",
  "mp3", "mp4", "m4a", "mov", "wav", "webm", "json",
]);

/** Lowercased final extension; dotfiles, trailing dots and dot-free names have none. */
export function extensionOf(name: string): string | null {
  const i = name.lastIndexOf(".");
  if (i <= 0 || i === name.length - 1) return null;
  return name.slice(i + 1).toLowerCase();
}

/** Display-name hygiene: strip control chars and path separators, cap at 200 chars, never empty. */
export function sanitizeFilename(name: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = name.replace(/[\u0000-\u001f\u007f/\\]/g, "").trim();
  return cleaned.slice(0, 200) || "file";
}

const SVG_MIME = "image/svg+xml";

function acceptMatches(entry: string, ext: string | null, declaredMime: string): boolean {
  const e = entry.trim().toLowerCase();
  if (e.startsWith(".")) return ext !== null && e === `.${ext}`;
  if (e.endsWith("/*")) return declaredMime.startsWith(e.slice(0, -1));
  return declaredMime === e;
}

export function admitType(name: string, declaredMime: string, accept: string[] | undefined): { ok: true } | { ok: false; code: "upload_type_mismatch" } {
  const refuse = { ok: false as const, code: "upload_type_mismatch" as const };
  const ext = extensionOf(name);
  const mime = declaredMime.trim().toLowerCase();
  const acceptLower = accept?.map((a) => a.trim().toLowerCase());
  // svg is admitted only when the field names it explicitly — a wildcard like image/* never lets it in
  if (ext === "svg" || mime === SVG_MIME) {
    if (!acceptLower?.some((a) => a === ".svg" || a === SVG_MIME)) return refuse;
  }
  // extension gate: the default allowlist, extended only by explicit `.ext` accept entries
  const extListed = ext !== null && (DEFAULT_EXTENSIONS.has(ext) || acceptLower?.includes(`.${ext}`) === true);
  if (!extListed && !(ext === "svg" && acceptLower?.includes(SVG_MIME))) return refuse;
  // accept gate: when the field constrains types, the declared mime or extension must match an entry
  if (acceptLower && acceptLower.length > 0 && !acceptLower.some((a) => acceptMatches(a, ext, mime))) return refuse;
  return { ok: true };
}

const HEIC_FAMILY: ReadonlySet<string> = new Set(["image/heic", "image/heif"]);

// Container-equivalence families (controller ruling): sniffers see the
// container, browsers declare the document type — same family, no mismatch.
// CFB carries the legacy Office formats; zip carries OOXML/ODF.
const CFB_FAMILY: ReadonlySet<string> = new Set([
  "application/x-cfb", "application/msword", "application/vnd.ms-excel", "application/vnd.ms-powerpoint",
]);
const inZipFamily = (mime: string): boolean =>
  mime === "application/zip"
  || mime.startsWith("application/vnd.openxmlformats-officedocument.")
  || mime.startsWith("application/vnd.oasis.opendocument.");

/** True when the sniffed content contradicts the declared mime. Null sniff passes (text-likes sniff nothing). */
export function mimeMismatch(declared: string, sniffed: string | null): boolean {
  if (sniffed === null) return false;
  const d = declared.trim().toLowerCase();
  const s = sniffed.trim().toLowerCase();
  if (HEIC_FAMILY.has(d) && HEIC_FAMILY.has(s)) return false;
  if (CFB_FAMILY.has(d) && CFB_FAMILY.has(s)) return false;
  if (inZipFamily(d) && inZipFamily(s)) return false;
  return d !== s;
}

/**
 * Ruling 17: a signature is stored ONLY as a sharp re-encode of the sniffed-PNG
 * buffer — the decode/encode round-trip drops every ancillary chunk (EXIF, tEXt,
 * time stamps), making §5's "re-encoded PNG" literal. Lazy import like
 * lib/files/heic.ts — only the completion path pays sharp's load.
 */
export async function reencodePng(buf: Buffer): Promise<Buffer> {
  const sharp = (await import("sharp")).default;
  return sharp(buf).png().toBuffer();
}
