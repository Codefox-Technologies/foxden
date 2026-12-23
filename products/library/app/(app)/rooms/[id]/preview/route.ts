import { routeUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { previewLink, previewRoomLink } from "@/lib/rooms/links";
import { RoomRefusal } from "@/lib/rooms/rooms";
import { NotFoundError } from "@/lib/spaces/access";

/**
 * GET /rooms/<id>/preview[?as=<invitee>]: makes a 30-minute preview that records nothing, and goes there.
 * A plain link, so the tab is never a blocked pop-up. The room's managers only; anyone else gets the 404
 * of a room they cannot see.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await routeUser();
  if (!user) return new Response("Sign in again, then open the preview.", { status: 401 });
  try {
    const as = new URL(request.url).searchParams.get("as");
    const viewer = viewerOf(user);
    const { link } = as ? await previewLink(getDb(), viewer, as) : await previewRoomLink(getDb(), viewer, (await params).id);
    return new Response(null, { status: 303, headers: { location: link, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  } catch (err) {
    if (err instanceof RoomRefusal || err instanceof NotFoundError) return new Response("Not found", { status: 404 });
    throw err;
  }
}
