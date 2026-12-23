import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { shareDialog } from "@/lib/shares/read";

/** A read, so it is a GET: opening Share sends nothing anywhere. `shareDialog` checks the edit right. */
export const runtime = "nodejs";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  let viewer;
  try {
    viewer = viewerOf(await requireActionUser());
  } catch {
    return Response.json({ error: "You are signed out. Sign in again to share this page." }, { status: 401 });
  }
  return Response.json(await shareDialog(getDb(), viewer, (await params).id), { headers: { "Cache-Control": "private, no-store" } });
}
