/**
 * What the client record's upload and download routes work out for
 * themselves. Pure, so it is tested on its own.
 */

/** The most a title holds (the documents table's CHECK). */
const TITLE_MAX = 200;

/**
 * A title for a document nobody named: the file's name without its extension,
 * its separators read as spaces ("security-audit_october.pdf" is "security
 * audit october"); else the first line of pasted text, its Markdown heading
 * marks dropped; else "Untitled document". Upload is one gesture, so nothing
 * asks for a title first; the card's menu renames it.
 */
export function titleFromUpload(fileName: string | null | undefined, text: string | null | undefined): string {
  const base = String(fileName ?? "").split(/[\\/]/).pop() ?? "";
  const stem = base.replace(/\.[A-Za-z0-9]{1,8}$/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  if (stem) return stem.slice(0, TITLE_MAX);
  const line = String(text ?? "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*#{1,6}\s+/, "").replace(/[*_`]+/g, "").trim())
    .find(Boolean);
  return line ? line.slice(0, TITLE_MAX) : "Untitled document";
}

/**
 * `Content-Disposition` for a file, an attachment unless asked otherwise: an
 * ASCII fallback name for old clients and the real one in RFC 5987's
 * `filename*`. Nothing a stored name holds can break out of the header, and a
 * name beyond Latin-1 (an em dash, as every title Fennec gives its own paper
 * has) cannot throw building it.
 */
export function attachmentDisposition(name: string, type: "attachment" | "inline" = "attachment"): string {
  const clean = name.replace(/[\r\n]/g, " ").trim() || "document";
  const ascii = clean.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(clean).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/**
 * The type a download is served as. A page or an image that can carry script
 * (HTML, SVG, XML) goes out as plain bytes: the attachment, nosniff and the
 * sandbox already keep it from running, and this is the third lock.
 */
export function servedType(contentType: string): string {
  const type = contentType.toLowerCase().split(";")[0]!.trim();
  if (type === "text/html" || type === "application/xhtml+xml" || type.includes("svg") || type.endsWith("/xml") || type.endsWith("+xml")) {
    return "application/octet-stream";
  }
  return contentType;
}
