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
