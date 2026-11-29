import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { calendarEventsRoute } from "@/lib/calendar-handlers";

export const dynamic = "force-dynamic";

/**
 * Read-through calendar-events endpoint for CalendarView: the caller's events
 * for `?from=&to=` (ISO, at most 45 days). The rules are `calendarEventsRoute`
 * (lib/calendar-handlers.ts), shared with the list_calendar_events tool.
 */
export async function GET(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return calendarEventsRoute(ctx, req);
}
