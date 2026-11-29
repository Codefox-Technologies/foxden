import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { syncCalendarNowRoute } from "@/lib/calendar-handlers";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * The Sync button: the caller's calendar now, and new photos while at it. The
 * rules are `syncCalendarNowRoute` (lib/calendar-handlers.ts), shared with the
 * sync_calendar_now tool.
 */
export async function POST() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return syncCalendarNowRoute(ctx);
}
