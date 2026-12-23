import { contentDisposition } from "@codefox/shared/files/serve.ts";

/** The most a title holds (the documents table's CHECK). */
const TITLE_MAX = 200;

/**
 * The file's name without its extension ("security-audit_october.pdf" is "security audit october"); else
 * the first line of pasted text without its Markdown heading marks; else "Untitled document".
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
 * An ASCII fallback name and the real one in RFC 5987's `filename*`. Nothing a stored name holds can break
 * out of the header, and a name beyond Latin-1 cannot throw building it.
 */
export function attachmentDisposition(name: string, type: "attachment" | "inline" = "attachment"): string {
  return contentDisposition(name.trim() ? name : "document", type);
}

/**
 * A type that can carry script (HTML, SVG, XML) goes out as plain bytes, a third lock beside the
 * attachment with nosniff and the sandbox.
 */
export function servedType(contentType: string): string {
  const type = contentType.toLowerCase().split(";")[0]!.trim();
  if (type === "text/html" || type === "application/xhtml+xml" || type.includes("svg") || type.endsWith("/xml") || type.endsWith("+xml")) {
    return "application/octet-stream";
  }
  return contentType;
}
