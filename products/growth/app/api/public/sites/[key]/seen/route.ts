import { clientIp } from "@/lib/auth/request-guard";
import { getDb } from "@/lib/db/client";
import { countSite, piecesByKey, readSeen, seenAllowed, seenCounts, SITE_GUARDS } from "@/lib/sites/counts";
import { readCapped } from "@/lib/public/body";
import { siteAnswers, siteByKey } from "@/lib/sites/sites";
import { siteSurveyCounts } from "@/lib/feedback/site-surveys";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Only an event the script sends and a piece the site lists, from one of a live site's own addresses. Nothing
 * about the visitor is kept.
 */
const NOTHING = { "cache-control": "no-store", vary: "origin", "x-content-type-options": "nosniff" } as const;

export async function POST(req: Request, { params }: { params: Promise<{ key: string }> }): Promise<Response> {
  if (!seenAllowed(clientIp(req) ?? "unknown")) return new Response(null, { status: 429, headers: { ...NOTHING, "retry-after": "60" } });
  const { key } = await params;
  const bytes = await readCapped(req, SITE_GUARDS.seenBytes);
  if (!bytes) return new Response(null, { status: 413, headers: NOTHING });
  const text = new TextDecoder().decode(bytes);
  const seen = readSeen(text);
  if (!seen) return new Response(null, { status: 400, headers: NOTHING });
  const db = getDb();
  const site = await siteByKey(db, key);
  if (!site || !siteAnswers(site)) return new Response(null, { status: 404, headers: NOTHING });
  const origin = req.headers.get("origin");
  if (!origin || !site.origins.includes(origin)) return new Response(null, { status: 403, headers: NOTHING });
  // A survey's events count only for a site survey of this site that is on.
  const counts = seen.event.startsWith("survey_") ? await siteSurveyCounts(db, site.id, seen.piece) : seenCounts(site, await piecesByKey(db, site), seen);
  if (!counts) return new Response(null, { status: 400, headers: { ...NOTHING, "access-control-allow-origin": origin } });
  await countSite(db, site.id, seen.event, seen.piece);
  return new Response(null, { status: 204, headers: { ...NOTHING, "access-control-allow-origin": origin } });
}
