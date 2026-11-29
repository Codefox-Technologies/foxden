import { requireApiUser } from "@/lib/auth/require-api-user";
import { clearNotifications, feed, unreadCount } from "@/lib/notifications/service";
import { idsOf } from "./ids";

export const dynamic = "force-dynamic";

/**
 * GET /api/notifications: the signed-in person's feed and unread count, for
 * the admin shell's bell. Session-scoped: the feed is one person's own rows,
 * so no user id is ever taken from the caller. Dashboard chrome, not /api/v1.
 */
export async function GET(): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const [data, unread] = await Promise.all([feed(user.id), unreadCount(user.id)]);
  return Response.json({ unread, data });
}

/** DELETE /api/notifications: clear `{ ids }`, or the whole feed with no ids. Another person's ids are a no-op. */
export async function DELETE(req: Request): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  return Response.json({ cleared: await clearNotifications(user.id, await idsOf(req)) });
}
