import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { pageAuthors } from "@/lib/history/authors";
import { personProfile } from "@/lib/settings/workspace";

/**
 * GET /api/pages/<id>/authors: who last wrote each block of a doc as it reads now (lib/history/authors.ts), for
 * "Show authors", under the page route's own check (`getPage`). A page the reader cannot open is a 404 like a
 * missing one, as it is at /p/<id>. Each author comes with Admin's photo, for the key's and the cards' faces.
 */
export const runtime = "nodejs";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  let viewer;
  try {
    viewer = viewerOf(await requireActionUser());
  } catch {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const found = await pageAuthors(getDb(), viewer, (await params).id, { photoOf: async (email) => (await personProfile(email))?.photoUrl ?? null });
  if (!found) return Response.json({ error: "not-found" }, { status: 404 });
  return Response.json(found, { headers: { "Cache-Control": "private, no-store" } });
}
