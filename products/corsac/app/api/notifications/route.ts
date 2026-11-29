import { requireApiUser } from "@/lib/auth/require-api-user";
import { db } from "@/lib/db/client";
import { clearNotifications, listNotifications, unreadCount } from "@/lib/notifications/service";

/**
 * GET /api/notifications — the signed-in user's feed (recent rows) and their
 * unread count, for the dashboard bell. Session-scoped: the feed is one user's
 * own rows, so no id is ever accepted from the caller. Not part of the public
 * /api/v1 surface — this is dashboard chrome polled by NotificationBell.
 */
const FEED_LIMIT = 20;

export async function GET(): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;

  const [rows, unread] = await Promise.all([
    listNotifications(db, user.id, { limit: FEED_LIMIT }),
    unreadCount(db, user.id),
  ]);

  return Response.json({
    unread,
    data: rows.map((r) => ({
      id: r.id,
      event: r.event,
      documentId: r.documentId,
      documentTitle: r.documentTitle,
      actorName: r.actorName,
      readAt: r.readAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
    })),
  });
}

/**
 * DELETE /api/notifications — clear the user's feed. Body `{ ids: string[] }`
 * clears that set; an empty/absent body clears all of it. Same scoping as
 * POST /read: another user's ids are a no-op.
 */
export async function DELETE(req: Request): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;

  let ids: string[] | undefined;
  try {
    const body = (await req.json()) as { ids?: unknown };
    if (Array.isArray(body?.ids)) ids = body.ids.filter((x): x is string => typeof x === "string");
  } catch {
    // No/invalid body → clear all.
  }

  const cleared = await clearNotifications(db, user.id, ids);
  return Response.json({ cleared });
}
