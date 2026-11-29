import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { getAllowedUser } from "@/lib/session";
import { clearFeed, feed, unreadCount } from "@/modules/notifications/feed";
import { idsOf } from "./ids";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/notifications: the signed-in person's bell (recent rows and the
 * unread count). Session-scoped: the feed is one person's own rows, so no
 * user id is ever taken from the caller.
 */
export async function GET(): Promise<NextResponse> {
  const user = await getAllowedUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const [data, unread] = await Promise.all([feed(db, user.id), unreadCount(db, user.id)]);
  return NextResponse.json({ unread, data });
}

/** DELETE /api/notifications: clear `{ ids }`, or the whole feed with no ids. Another person's ids are a no-op. */
export async function DELETE(req: Request): Promise<NextResponse> {
  const user = await getAllowedUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ cleared: await clearFeed(db, user.id, await idsOf(req)) });
}
