
import { routeUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { lookLogo } from "@/lib/rooms/look";
import { roomFor } from "@/lib/rooms/rooms";

/** GET /rooms/<id>/logo: the room's logo, from its look's source, for the Look screen's preview. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await routeUser();
  if (!user) return new Response("Sign in again.", { status: 401 });
  const access = await roomFor(getDb(), viewerOf(user), (await params).id);
  const logo = access ? await lookLogo(getDb(), access.room) : null;
  if (!logo) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(logo.bytes), { headers: { "content-type": logo.type, "cache-control": "private, no-cache", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox" } });
}
