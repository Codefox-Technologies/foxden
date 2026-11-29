import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { getCurrentAdmin } from "@/lib/session";
import { NO_STORE, readIds, sameOrigin } from "@/modules/notifications/http";
import { clearNotifications, listNotifications, unreadCount } from "@/modules/notifications/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/notifications: the signed-in console user's bell (recent rows) and unread count, polled by the console's
 * `NotificationBell`. Session-scoped: the feed is one person's own rows, so no id is ever taken from the caller.
 * Anyone who can open the console (owner or member) has a bell; without a console session it is 401.
 */
export async function GET(): Promise<Response> {
  const admin = await getCurrentAdmin();
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const [rows, unread] = await Promise.all([listNotifications(db, admin.identityId), unreadCount(db, admin.identityId)]);
  return NextResponse.json(
    {
      unread,
      data: rows.map((r) => ({
        id: r.id,
        topic: r.topic,
        kind: r.kind,
        title: r.title,
        body: r.body,
        href: r.href,
        actorName: r.actorName,
        readAt: r.readAt?.toISOString() ?? null,
        createdAt: r.createdAt.toISOString(),
      })),
    },
    { headers: NO_STORE },
  );
}

/**
 * DELETE /api/notifications: clear the person's bell. Body `{ ids }` clears that set; no body clears it all.
 * Another person's ids are a no-op.
 */
export async function DELETE(req: Request): Promise<Response> {
  if (!sameOrigin(req)) return NextResponse.json({ error: "Bad origin" }, { status: 403 });
  const admin = await getCurrentAdmin();
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const cleared = await clearNotifications(db, admin.identityId, await readIds(req));
  return NextResponse.json({ cleared });
}
