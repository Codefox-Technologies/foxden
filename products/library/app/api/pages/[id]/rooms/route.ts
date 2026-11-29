import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { addToRoomView } from "@/lib/rooms/screens";

/**
 * GET /api/pages/<id>/rooms: what "Add to a room" shows as it opens (components/rooms/AddToRoomDialog.tsx), the rooms
 * this person changes that may show the page and its versions, under `addToRoomView`'s own checks. A read, so it is a
 * GET: opening the dialog writes nothing, and only its own Add and publish does (den gate G6).
 */
export const runtime = "nodejs";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  let viewer;
  try {
    viewer = viewerOf(await requireActionUser());
  } catch {
    return Response.json({ error: "You are signed out. Sign in again to add this page to a room." }, { status: 401 });
  }
  return Response.json(await addToRoomView(getDb(), viewer, (await params).id), { headers: { "Cache-Control": "private, no-store" } });
}
