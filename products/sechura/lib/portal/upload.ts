/**
 * Stricter than staff's list (lib/core/card/files.ts). Never markup, archives, media or executables.
 * `maxTotalBytes`: nginx turns away anything over 30 MB (deploy/nginx-*.conf, client_max_body_size) with a
 * page of its own, so the browser says so before sending.
 */
export const CLIENT_UPLOAD = {
  maxBytes: 10 * 1024 * 1024,
  maxTotalBytes: 25 * 1024 * 1024,
  maxFiles: 5,
  extensions: new Set(["jpg", "jpeg", "png", "webp", "gif", "heic", "heif", "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "txt", "csv", "rtf"]),
} as const;
