import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { pagePreview } from "@/lib/pages/preview";

/** A page the reader cannot open is a 404 like a missing one. */
export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  let viewer;
  try {
    viewer = viewerOf(await requireActionUser());
  } catch {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const version = Number(new URL(request.url).searchParams.get("v")) || undefined;
  const found = await pagePreview(getDb(), viewer, (await params).id, { version });
  if (!found) return Response.json({ error: "not-found" }, { status: 404 });
  return Response.json(found, { headers: { "Cache-Control": "private, no-store" } });
}
