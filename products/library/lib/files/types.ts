/** The file types Library shows in place, shared by the server (what it serves inline) and the preview (what it draws). */

/**
 * A picture or a film: any raster image or any video, as the bytes were sniffed (lib/files/blobs.ts). Neither has text
 * to scan for a credential, so neither is held for not being scanned (owner): it leaves Library, reaches
 * an agent and goes into an export like any other page, whatever its size, and stays unsearchable by text. An SVG is
 * not one: it is XML text, read and scanned as text (lib/files/extract.ts).
 */
export const isPictureOrFilm = (contentType: string): boolean => (contentType.startsWith("image/") && contentType !== "image/svg+xml") || contentType.startsWith("video/");

/**
 * Whether a file version Vulpes could not read stays held at the boundaries until a manager releases it
 * (lib/files/release.ts): everything but a picture or a film. The extractor decides the hold by it, once
 * (lib/files/extract.ts), and every boundary reads the version's flag.
 */
export const heldWhenNotScanned = (contentType: string): boolean => !isPictureOrFilm(contentType);

/** The image types a doc shows inline. SVG is not one: it is a document that can carry script. */
export const IMAGE_TYPES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);

/** Sound the browser plays itself, as `file-type` names it. */
export const AUDIO_TYPES: ReadonlySet<string> = new Set(["audio/mpeg", "audio/wav", "audio/ogg", "audio/flac", "audio/x-flac", "audio/aac", "audio/mp4", "audio/x-m4a", "audio/webm", "audio/opus"]);

/** What is served inline as sniffed: PDFs (through PDF.js), those images, video and sound. */
export const INLINE_TYPES: ReadonlySet<string> = new Set(["application/pdf", ...IMAGE_TYPES, "video/mp4", "video/webm", "video/quicktime", "video/ogg", ...AUDIO_TYPES]);

/**
 * How the preview draws a file (components/files/FilePreview.tsx). The type was sniffed from the bytes
 * (lib/files/blobs.ts), which knows a PDF from a PNG but calls every text file `text/plain` and an SVG
 * with a prolog `application/xml`, so the name only ever narrows text: it never makes bytes that are
 * not text into something else.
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

/** Whether the preview draws this type (components/files/FilePreview.tsx); anything else gets the file's card. */
export const previewable = (contentType: string, name: string) => fileView(contentType, name) !== "card";

const LOCKED = "default-src 'none'; sandbox";
/** An SVG is drawn with its own styles and embedded images, and nothing else: no script, no network. */
const SVG_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; sandbox";

/**
 * What a version is served as when it is not a download (lib/files/serve.ts): its type and policy, or
 * null for an attachment. An SVG goes out as an image, so an `<img>` draws it (where it never runs
 * script), and text as UTF-8 text; HTML stays an attachment, because a page of someone else's markup
 * at a Library URL is a page that looks like Library. The preview draws HTML from its bytes instead,
 * in a sandboxed frame (components/files/HtmlView.tsx).
 */
export function inlineAs(contentType: string, name: string): { type: string; policy: string } | null {
  if (INLINE_TYPES.has(contentType)) return { type: contentType, policy: LOCKED };
  const view = fileView(contentType, name);
  if (view === "svg") return { type: "image/svg+xml", policy: SVG_POLICY };
  if (view === "markdown" || view === "csv" || view === "json" || view === "text") return { type: "text/plain; charset=utf-8", policy: LOCKED };
  return null;
}
