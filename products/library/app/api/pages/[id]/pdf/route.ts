import { routeUser, viewerOf } from "@/lib/auth/require";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { getDb } from "@/lib/db/client";
import { crossOrigin, unauthorized } from "@/lib/files/http";
import { requestRender, rendersOf, type RenderRequest } from "@/lib/render/jobs";

/**
 * A page's PDFs (design §10; lib/render/jobs.ts).
 *   POST /api/pages/<id>/pdf[?version=<n>]  asks for one: 202 with the render (200 when that version's is
 *                                          already waiting), or `{ error, message }`
 *   GET  /api/pages/<id>/pdf               the page's renders, newest first, each with its PDF where the
 *                                          viewer can open it; [] for a page they cannot read
 */
export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };
type Refusal = Extract<RenderRequest, { ok: false }>["reason"];

const STATUS: Record<Refusal, number> = {
  "not-configured": 503,
  "not-found": 404,
  forbidden: 403,
  mirrored: 403,
  "not-renderable": 409,
  empty: 409,
  "no-such-version": 404,
};

export async function POST(request: Request, { params }: Params): Promise<Response> {
  if (!isSameOrigin(request)) return crossOrigin();
  const user = await routeUser();
  if (!user) return unauthorized();
  const raw = new URL(request.url).searchParams.get("version");
  const version = raw && /^[1-9]\d{0,8}$/.test(raw) ? Number(raw) : null;
  const asked = await requestRender(getDb(), { viewer: viewerOf(user), pageId: (await params).id, version });
  if (!asked.ok) return Response.json({ error: asked.reason, message: asked.message }, { status: STATUS[asked.reason] });
  return Response.json({ render: asked.render }, { status: asked.again ? 200 : 202 });
}

export async function GET(_request: Request, { params }: Params): Promise<Response> {
  const user = await routeUser();
  if (!user) return unauthorized();
  return Response.json({ renders: await rendersOf(getDb(), viewerOf(user), (await params).id) }, { headers: { "Cache-Control": "no-store" } });
}
