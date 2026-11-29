import { createCapabilityTokens } from "@codefox/shared/crypto/capability-token.ts";
import { env } from "@/lib/config/env";

export const SIGNED_URL_TTL_MS = 60 * 60 * 1000;
export const EXPORT_URL_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** §10: HMAC over the file id + expiry — the id is the public name of the key; the storage key itself never leaves the server. Signs `file:<id>:<expiresMs>`. */
const fileTokens = createCapabilityTokens({ secret: () => env().APP_SECRET, namespace: "file" });

function sign(fileId: string, expiresMs: number): string {
  return fileTokens.mint([fileId], { expiresMs });
}

export function signedFilePath(fileId: string, ttlMs = SIGNED_URL_TTL_MS, now = Date.now()): string {
  const exp = now + ttlMs;
  return `/api/public/files/${fileId}?exp=${exp}&sig=${sign(fileId, exp)}`;
}

export function signedFileUrl(fileId: string, ttlMs?: number): string {
  return env().FORMS_ORIGIN + signedFilePath(fileId, ttlMs);
}

export function verifyFileSig(fileId: string, exp: string | null, sig: string | null, now = Date.now()): boolean {
  return fileTokens.verifyExpiring([fileId], exp, sig, now);
}

/**
 * RFC 6266 disposition with the RFC 5987 encoded form: an ASCII-only quoted
 * fallback (non-ASCII collapsed to `_`, quotes/backslashes escaped) plus
 * `filename*=UTF-8''…` percent-encoded to the 5987 attr-char set.
 */
export function contentDispositionFor(name: string, inline: boolean): string {
  const fallback = name
    .replace(/[^\x20-\x7e]/g, "_")
    .replace(/[\\"]/g, (c) => `\\${c}`);
  // encodeURIComponent leaves !'()* bare; RFC 5987 attr-char excludes '()* — encode them too.
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${inline ? "inline" : "attachment"}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/** Not purged, retention not passed, and scanned clean or unscanned-by-config (ruling 2: the ClamAV gate exists from day one). */
export function servable(
  file: { purgedAt: Date | null; retentionAt: Date | null; scanStatus: string },
  now: Date = new Date(),
): boolean {
  if (file.purgedAt !== null) return false;
  if (file.retentionAt !== null && file.retentionAt.getTime() <= now.getTime()) return false;
  return file.scanStatus === "clean" || file.scanStatus === "skipped";
}
