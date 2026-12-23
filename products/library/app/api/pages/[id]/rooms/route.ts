import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { addToRoomView } from "@/lib/rooms/screens";

/** A read, so it is a GET: opening the dialog writes nothing. */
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
