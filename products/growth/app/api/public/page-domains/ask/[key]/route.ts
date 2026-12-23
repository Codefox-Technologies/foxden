import { askAllows, askKeyMatches } from "@/lib/pages/domains";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * The box's Caddy asks before it fetches a certificate for a host. The key (`GROWTH_PAGE_DOMAINS_KEY`) is
 * compared in constant time: without it, or while none is set, always 404. The caller's address proves nothing
 * (Docker's bridge), so it is not read. 200 only for an address a manager added whose DNS points here
 * (`askAllows`).
 */
const NONE = { "cache-control": "no-store" } as const;

export async function GET(req: Request, { params }: { params: Promise<{ key: string }> }): Promise<Response> {
  if (!askKeyMatches((await params).key)) return new Response(null, { status: 404, headers: NONE });
  const allowed = await askAllows(new URL(req.url).searchParams.get("domain"));
  return new Response(null, { status: allowed ? 200 : 404, headers: NONE });
}
