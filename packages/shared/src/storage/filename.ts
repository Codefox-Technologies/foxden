/**
 * A display name, never a path: control characters and path separators stripped, at most 200 characters, never
 * empty. A download's header is written by `contentDisposition` (`files/serve.ts`).
 */
export function sanitizeFilename(name: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = name.replace(/[\u0000-\u001f\u007f/\\]/g, "").trim();
  return cleaned.slice(0, 200) || "file";
}
