import { baseSecurityHeaders } from "@codefox/shared/http/security-headers.mjs";
import { firstHopClientIp } from "@codefox/shared/http/client-ip.ts";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { WEB_COPY_CSP } from "@/lib/campaigns/web-copy-headers";

/**
 * Every header an archive address wears, one set for the proxy and the routes: never cached (a withdrawn quote must
 * vanish at once), `noindex` until a person who can manage Growth lets search engines in, and for a campaign's page
 * (an email's own HTML) the content policy that runs nothing.
 */
export function archiveHeaders(kind: "index" | "entry" | "feed", searchEngines: boolean): Record<string, string> {
  const out: Record<string, string> = Object.fromEntries(baseSecurityHeaders().map((h: { key: string; value: string }) => [h.key, h.value]));
  if (!searchEngines) out["X-Robots-Tag"] = "noindex";
  if (kind === "entry") out["Content-Security-Policy"] = WEB_COPY_CSP;
  if (kind !== "feed") out["Cache-Control"] = "no-store";
  return out;
}

/** The archive pages' own limit, so a flood never reaches the database here. */
export const ARCHIVE_PROXY_LIMIT = { max: 600, windowMs: 60_000 } as const;

/**
 * The proxy's headers for an archive address, read after the per-address limit; past it, `noindex` with no read (the
 * route refuses the request anyway).
 */
export async function archivePathHeaders(params: Record<string, string>, kind: "index" | "entry" | "feed", req?: Request): Promise<Record<string, string>> {
  const ip = req ? (firstHopClientIp(req) ?? "unknown") : "unknown";
  if (!rateLimitInfo("growth-archive-headers", ip, ARCHIVE_PROXY_LIMIT).ok) return archiveHeaders(kind, false);
  const { getDb } = await import("@/lib/db/client");
  const { liveArchive } = await import("./archive-render");
  const live = params.slug ? await liveArchive(getDb(), params.slug).catch(() => null) : null;
  return archiveHeaders(kind, live?.archive.searchEngines ?? false);
}
