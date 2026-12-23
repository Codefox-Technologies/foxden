import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { clientIp } from "@/lib/auth/request-guard";
import { getDb } from "@/lib/db/client";
import { KNOWN_LIMITS, knownForSite, knownPerson, NOT_KNOWN } from "@/lib/feedback/known";
import { visitorKeys } from "@/lib/pages/visits";
import { readCapped } from "@/lib/public/body";
import { siteAnswers, siteByKey } from "@/lib/sites/sites";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * `{"known":false}` is byte for byte the same for every case that is not a known person (no such browser, not
 * joined, objected, archived, a stale handle). A known one gets survey keys only, never a value. Only from a
 * live site's own addresses.
 */
const NOTHING = { "cache-control": "no-store", vary: "origin", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" } as const;

export async function POST(req: Request, { params }: { params: Promise<{ key: string }> }): Promise<Response> {
  const { key } = await params;
  const db = getDb();
  const site = await siteByKey(db, key);
  if (!site || !siteAnswers(site)) return new Response(null, { status: 404, headers: NOTHING });
  const origin = req.headers.get("origin");
  if (!origin || !site.origins.includes(origin)) return new Response(null, { status: 403, headers: NOTHING });
  const headers = { ...NOTHING, "access-control-allow-origin": origin, "content-type": "application/json" };
  if (!rateLimitInfo("growth-site-known", visitorKeys(clientIp(req) ?? null)[0]!.key, { max: 30, windowMs: 60_000 }).ok) return new Response(null, { status: 429, headers: { ...headers, "retry-after": "60" } });
  const bytes = await readCapped(req, KNOWN_LIMITS.body);
  if (!bytes) return new Response(null, { status: 413, headers });
  let body: { v?: unknown; k?: unknown } = {};
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as typeof body;
  } catch {
    /* not JSON: nobody */
  }
  const person = await knownPerson(db, { visitor: body.v, handle: body.k });
  const answer = person ? await knownForSite(db, site.id, person.contactId) : NOT_KNOWN;
  return new Response(JSON.stringify(answer), { status: 200, headers });
}
