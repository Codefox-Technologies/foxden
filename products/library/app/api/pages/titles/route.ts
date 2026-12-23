import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { pagesTitled } from "@/lib/search/query";

export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  let viewer;
  try {
    viewer = viewerOf(await requireActionUser());
  } catch {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const pages = await pagesTitled(getDb(), viewer, new URL(request.url).searchParams.get("q") ?? "");
  return Response.json({ pages: pages.map((p) => ({ id: p.id, title: p.title, space: { name: p.space.name } })) });
}
