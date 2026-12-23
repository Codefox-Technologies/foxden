/**
 * As the bytes were sniffed. Neither has text to scan for a credential, so neither is held for not being
 * scanned. An SVG is not one: it is XML text, read and scanned as text.
 */
export const isPictureOrFilm = (contentType: string): boolean => (contentType.startsWith("image/") && contentType !== "image/svg+xml") || contentType.startsWith("video/");

/**
 * Everything but a picture or a film. The extractor decides the hold by it, once, and every boundary reads
 * the version's flag.
 */
export const heldWhenNotScanned = (contentType: string): boolean => !isPictureOrFilm(contentType);

/** The image types a doc shows inline. SVG is not one: it is a document that can carry script. */
export const IMAGE_TYPES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);

const AUDIO_TYPES: ReadonlySet<string> = new Set(["audio/mpeg", "audio/wav", "audio/ogg", "audio/flac", "audio/x-flac", "audio/aac", "audio/mp4", "audio/x-m4a", "audio/webm", "audio/opus"]);

/** What is served inline as sniffed: PDFs (through PDF.js), those images, video and sound. */
export const INLINE_TYPES: ReadonlySet<string> = new Set(["application/pdf", ...IMAGE_TYPES, "video/mp4", "video/webm", "video/quicktime", "video/ogg", ...AUDIO_TYPES]);

/**
 * The sniffer calls every text file `text/plain` and an SVG with a prolog `application/xml`, so the name
 * only ever narrows text: it never makes bytes that are not text into something else.
 */
export type FileView = "pdf" | "image" | "svg" | "video" | "audio" | "html" | "markdown" | "csv" | "json" | "text" | "card";

const TEXT_TYPES: ReadonlySet<string> = new Set(["text/plain", "application/xml", "application/json"]);
const extension = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";

export function fileView(contentType: string, name: string): FileView {
  if (contentType === "application/pdf") return "pdf";
  if (IMAGE_TYPES.has(contentType)) return "image";
  if (contentType.startsWith("video/") && INLINE_TYPES.has(contentType)) return "video";
  if (AUDIO_TYPES.has(contentType)) return "audio";
  if (!TEXT_TYPES.has(contentType)) return "card";
  const ext = extension(name);
  if (ext === "svg") return "svg";
  if (ext === "html" || ext === "htm") return "html";
  if (ext === "md" || ext === "markdown") return "markdown";
  if (ext === "csv" || ext === "tsv") return "csv";
  if (ext === "json" || contentType === "application/json") return "json";
  return "text";
}

const LOCKED = "default-src 'none'; sandbox";
/** An SVG is drawn with its own styles and embedded images, and nothing else: no script, no network. */
const SVG_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; sandbox";

/**
 * Null for an attachment. An SVG goes out as an image, where an `<img>` never runs its script; HTML stays
 * an attachment, because someone else's markup at a Library URL is a page that looks like Library.
 */
export function inlineAs(contentType: string, name: string): { type: string; policy: string } | null {
  if (INLINE_TYPES.has(contentType)) return { type: contentType, policy: LOCKED };
  const view = fileView(contentType, name);
  if (view === "svg") return { type: "image/svg+xml", policy: SVG_POLICY };
  if (view === "markdown" || view === "csv" || view === "json" || view === "text") return { type: "text/plain; charset=utf-8", policy: LOCKED };
  return null;
}
