import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { clearFeed, feedOf } from "@/lib/notifications";
import { idsOf } from "./ids";

/**
 * GET /api/notifications: the signed-in person's bell (their recent rows and
 * the unread count), polled by components/ArcticBell.tsx. DELETE clears
 * `{ ids }`, or the whole feed. Session-scoped: the feed is one person's own
 * rows, so no user id is ever taken from the caller, and another person's ids
 * match nothing.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json(await feedOf(ctx.userId), { headers: NO_STORE });
}

export async function DELETE(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ cleared: await clearFeed(ctx.userId, await idsOf(req)) });
}
