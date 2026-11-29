import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { shareDialog } from "@/lib/shares/read";

/**
 * GET /api/pages/<id>/shares: what the share dialog shows as it opens (components/shares/ShareDialog.tsx), under
 * `shareDialog`'s own check (an editor of the page, which is not in the trash). A read, so it is a GET: opening Share
 * sends nothing anywhere, and only the person's own press of Share, Send or Make link does (den gate G6).
 */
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
