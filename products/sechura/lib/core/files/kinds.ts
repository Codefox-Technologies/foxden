/**
 * Client-safe: no imports. `previewOf` is what the lightbox may draw in the page; the rest show an icon
 * and a download. The server serves a preview only when the bytes' own signature agrees (`signatureOf`),
 * whatever was declared.
 */

/** The largest file a record takes; the browser says so before sending one. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

export type FileKind = "image" | "pdf" | "video" | "audio" | "sheet" | "doc" | "file";
export type PreviewKind = "image" | "pdf" | "video" | "audio";

export const FILE_KINDS: ReadonlyArray<{ kind: FileKind; label: string }> = [
  { kind: "image", label: "Images" }, { kind: "pdf", label: "PDFs" }, { kind: "doc", label: "Documents" },
  { kind: "sheet", label: "Spreadsheets" }, { kind: "video", label: "Videos" }, { kind: "audio", label: "Audio" },
  { kind: "file", label: "Other" },
];

const extOf = (name: string) => (/\.([a-z0-9]{1,5})$/i.exec(name)?.[1] ?? "").toLowerCase();
const IMAGES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "image/heic", "image/heif"]);
const SHOWN_IMAGES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
const VIDEO = new Set(["video/mp4", "video/webm", "video/quicktime"]);
const AUDIO = new Set(["audio/mpeg", "audio/mp3", "audio/mp4", "audio/x-m4a", "audio/m4a", "audio/wav", "audio/x-wav", "audio/wave", "audio/webm"]);

export function fileKind(contentType: string, name: string): FileKind {
  const ext = extOf(name);
  if (IMAGES.has(contentType)) return "image";
  if (contentType === "application/pdf" || ext === "pdf") return "pdf";
  if (contentType.startsWith("video/")) return "video";
  if (contentType.startsWith("audio/")) return "audio";
  if (["xls", "xlsx", "ods", "csv"].includes(ext)) return "sheet";
  if (["doc", "docx", "odt", "rtf", "txt", "md", "ppt", "pptx", "odp"].includes(ext)) return "doc";
  return "file";
}

/** What the lightbox can draw for a file, or null for an icon and a download. */
export function previewOf(contentType: string, name: string): PreviewKind | null {
  if (SHOWN_IMAGES.has(contentType)) return "image";
  if (contentType === "application/pdf" && extOf(name) === "pdf") return "pdf";
  if (VIDEO.has(contentType)) return "video";
  if (AUDIO.has(contentType)) return "audio";
  return null;
}

/** Whether a server thumbnail can exist (a raster image, HEIC included). */
export const hasThumbnail = (contentType: string) => IMAGES.has(contentType);

/**
 * Null when the bytes aren't what the lightbox draws. The declared type only chooses between formats the
 * bytes agree with.
 */
export function signatureOf(b: Uint8Array, declared: string): { kind: PreviewKind; type: string } | null {
  if (b.length < 12) return null;
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { kind: "image", type: "image/jpeg" };
  if (b[0] === 0x89 && ascii(1, 4) === "PNG") return { kind: "image", type: "image/png" };
  if (ascii(0, 4) === "GIF8") return { kind: "image", type: "image/gif" };
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return { kind: "image", type: "image/webp" };
  if (ascii(0, 5) === "%PDF-") return { kind: "pdf", type: "application/pdf" };
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE") return { kind: "audio", type: "audio/wav" };
  if (ascii(0, 3) === "ID3" || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0)) return { kind: "audio", type: "audio/mpeg" };
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return declared.startsWith("audio/") ? { kind: "audio", type: "audio/webm" } : { kind: "video", type: "video/webm" };
  if (ascii(4, 8) === "ftyp") {
    const brand = ascii(8, 12);
    if (["heic", "heix", "hevc", "heim", "heis", "mif1", "msf1", "avif"].includes(brand)) return null;
    if (brand === "M4A " || declared.startsWith("audio/")) return { kind: "audio", type: "audio/mp4" };
    if (brand === "qt  ") return { kind: "video", type: "video/quicktime" };
    return { kind: "video", type: "video/mp4" };
  }
  return null;
}
