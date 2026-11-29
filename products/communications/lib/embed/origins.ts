import { AppError } from "@/lib/errors";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const WILDCARD = /^(https?):\/\/\*\.([^/?#]+)$/i;

function invalid(entry: string, reason: string): AppError {
  return new AppError("invalid_origin", 400, `${entry || "(empty)"}: ${reason}`);
}

// One entry of the allowed list, canonical: scheme://host[:port] with an optional leftmost "*." label.
export function normaliseOrigin(entry: string): string {
  const raw = entry.trim();
  const wildcard = WILDCARD.exec(raw);
  if (raw.includes("*") && !wildcard) throw invalid(raw, "a wildcard may only replace the leftmost host label, as in https://*.example.com.");
  let url: URL;
  try {
    url = new URL(wildcard ? `${wildcard[1]}://${wildcard[2]}` : raw);
  } catch {
    throw invalid(raw, "enter an origin such as https://www.example.com.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw invalid(raw, "only https origins are allowed (http for localhost and loopback).");
  if (url.username || url.password) throw invalid(raw, "an origin carries no credentials.");
  if (url.pathname !== "/" || url.search || url.hash || raw.endsWith("/")) throw invalid(raw, "an origin has no path, query or hash.");
  if (url.protocol === "http:" && !LOOPBACK.has(url.hostname)) throw invalid(raw, "only https origins are allowed (http for localhost and loopback).");
  if (wildcard && (LOOPBACK.has(url.hostname) || !url.hostname.includes(".") || /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname))) {
    throw invalid(raw, "a wildcard needs a registrable domain under it, as in https://*.example.com.");
  }
  return `${url.protocol}//${wildcard ? "*." : ""}${url.host}`;
}

// Does this exact browser origin match the list (or the instance itself)? Wildcards match subdomains only.
export function originAllowed(origin: string, allowed: readonly string[], instanceOrigin: string): boolean {
  if (!origin || origin === "null") return false;
  if (origin === instanceOrigin) return true;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.origin !== origin) return false;
  for (const entry of allowed) {
    if (entry === origin) return true;
    const wildcard = WILDCARD.exec(entry);
    if (wildcard && `${wildcard[1]}:` === url.protocol && url.host !== wildcard[2] && url.host.endsWith(`.${wildcard[2]}`)) return true;
  }
  return false;
}

// The one place the header is composed. 'self' keeps the preview page working with an empty list.
export function frameAncestors(allowed: readonly string[]): string {
  return ["frame-ancestors", "'self'", ...allowed].join(" ");
}
