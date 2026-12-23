import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { ownSchedule } from "@/lib/calendar-events";

export const dynamic = "force-dynamic";

/** The viewer's own calendar, never anybody else's: there is nothing to name whose. */
export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ events: await ownSchedule(ctx.userId) }, { headers: { "cache-control": "no-store" } });
}
