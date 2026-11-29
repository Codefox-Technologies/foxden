import { routeUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { previewLink, previewRoomLink } from "@/lib/rooms/links";
import { RoomRefusal } from "@/lib/rooms/rooms";
import { NotFoundError } from "@/lib/spaces/access";

/**
 * GET /rooms/<id>/preview: the room head's Preview (0046), opened in its own tab. Makes a 30-minute preview of the
 * room as a visitor who has just arrived sees it (or, with `?as=<invitee>`, as that person sees it), recording
 * nothing, and goes there. A plain link rather than a
 * button, so the tab it opens is never a blocked pop-up. The room's managers only; anyone else gets the 404 a
 * room they cannot see gets.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await routeUser();
  if (!user) return new Response("Sign in again, then open the preview.", { status: 401 });
  try {
    // `?as=<invitee>`: a person's row's "Preview as them", the room as that person sees it now (0044).
    const as = new URL(request.url).searchParams.get("as");
    const viewer = viewerOf(user);
    const { link } = as ? await previewLink(getDb(), viewer, as) : await previewRoomLink(getDb(), viewer, (await params).id);
    return new Response(null, { status: 303, headers: { location: link, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  } catch (err) {
    if (err instanceof RoomRefusal || err instanceof NotFoundError) return new Response("Not found", { status: 404 });
    throw err;
  }
}
