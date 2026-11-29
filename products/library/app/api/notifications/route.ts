import { routeUser, viewerOf } from "@/lib/auth/require";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { getDb } from "@/lib/db/client";
import { unauthorized } from "@/lib/files/http";
import { clearInbox, idsOf, listInbox } from "@/lib/notifications/inbox";

/**
 * GET /api/notifications: the signed-in person's inbox (design §9), newest first, with how many are
 * unread. DELETE: clear the ids given (`{ ids }`), or all of it.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const user = await routeUser();
  if (!user) return unauthorized();
  return Response.json(await listInbox(getDb(), viewerOf(user)), { headers: { "cache-control": "no-store" } });
}

export async function DELETE(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return new Response("Bad origin", { status: 403 });
  const user = await routeUser();
  if (!user) return unauthorized();
  const ids = idsOf(await request.json().catch(() => ({})));
  if (ids === null) return Response.json({ error: "ids is a list of notification ids" }, { status: 400 });
  await clearInbox(getDb(), viewerOf(user), ids);
  return new Response(null, { status: 204 });
}
