import { clientIp } from "@/lib/auth/request-guard";
import { getDb } from "@/lib/db/client";
import { siteConfig, noteSeenFrom } from "@/lib/sites/config";
import { configAllowed } from "@/lib/sites/counts";
import { siteAnswers, siteByKey } from "@/lib/sites/sites";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * No session and no cookie. Only an Origin that is one of a live site's addresses gets an answer and CORS; any
 * other gets 403 and no CORS header, so a copied line on another website draws nothing.
 */
const NOTHING = { "cache-control": "no-store", vary: "origin", "x-content-type-options": "nosniff" } as const;

export async function GET(req: Request, { params }: { params: Promise<{ key: string }> }): Promise<Response> {
  if (!configAllowed(clientIp(req) ?? "unknown")) return new Response(null, { status: 429, headers: { ...NOTHING, "retry-after": "60" } });
  const { key } = await params;
  const db = getDb();
  const site = await siteByKey(db, key);
  if (!site || !siteAnswers(site)) return new Response(null, { status: 404, headers: NOTHING });
  const origin = req.headers.get("origin");
  if (!origin || !site.origins.includes(origin)) return new Response(null, { status: 403, headers: NOTHING });
  const body = await siteConfig(db, site, origin);
  await noteSeenFrom(db, site, origin);
  return Response.json(body, { status: 200, headers: { ...NOTHING, "access-control-allow-origin": origin } });
}
