import { routeUser, viewerOf } from "@/lib/auth/require";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { getDb } from "@/lib/db/client";
import { unauthorized } from "@/lib/files/http";
import { idsOf, markRead } from "@/lib/notifications/inbox";

/** POST /api/notifications/read: mark the ids given (`{ ids }`), or the whole inbox, read. */
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return new Response("Bad origin", { status: 403 });
  const user = await routeUser();
  if (!user) return unauthorized();
  const ids = idsOf(await request.json().catch(() => ({})));
  if (ids === null) return Response.json({ error: "ids is a list of notification ids" }, { status: 400 });
  await markRead(getDb(), viewerOf(user), ids);
  return new Response(null, { status: 204 });
}
