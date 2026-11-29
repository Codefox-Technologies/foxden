import { checkUrl } from "@codefoxai/pampas-core";

/** An exact origin (scheme, host, optional port) or null; shared with Head HTML's hosts. */
export function normalizeOrigin(raw: string, allowHttp: boolean): string | null {
  const candidate = raw.trim();
  if (candidate.includes("*") || checkUrl(candidate, allowHttp)) return null;
  const parsed = new URL(candidate);
  if (parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "" || candidate.includes("?") || candidate.includes("#")) return null;
  return parsed.origin;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1"]);

/**
 * An allowed embed origin: https, except plain http for a site on this machine (localhost, 127.0.0.1),
 * where a developer tries the embed before it goes live. Used by the editor and its save alike.
 */
export function normalizeEmbedOrigin(raw: string, allowHttp: boolean): string | null {
  let loopback = false;
  try {
    const parsed = new URL(raw.trim());
    loopback = parsed.protocol === "http:" && LOOPBACK.has(parsed.hostname);
  } catch {
    return null;
  }
  return normalizeOrigin(raw, allowHttp || loopback);
}
