import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { PATH_MAX_STEPS, pathBetween } from "@/lib/graph/walk";

/**
 * GET /api/graph/path?from=<id>&to=<id>[&max=<n>]: the shortest chain of links between two pages, either
 * way along each link (§7.4, the Path lens). A page the reader cannot open, a trashed one and a missing
 * one all answer the same 404 as "no such pages", so the route never says which of two ids exists (§7.5).
 * "Found nothing" is a 200 with `found: false`: it is a result, not an error.
 */
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  let viewer;
  try {
    viewer = viewerOf(await requireActionUser());
  } catch {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const params = new URL(request.url).searchParams;
  const from = params.get("from")?.trim();
  const to = params.get("to")?.trim();
  if (!from || !to) return Response.json({ error: "bad-request" }, { status: 400 });
  const asked = Number(params.get("max"));
  const maxSteps = Number.isInteger(asked) && asked >= 1 ? Math.min(asked, PATH_MAX_STEPS) : PATH_MAX_STEPS;
  const found = await pathBetween(getDb(), viewer, from, to, { maxSteps });
  if (!found) return Response.json({ error: "not-found" }, { status: 404 });
  return Response.json({ ...found, maxSteps }, { headers: { "Cache-Control": "private, no-store" } });
}
