import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { disconnectCalendar } from "@/lib/calendar-org";

export const dynamic = "force-dynamic";

export async function POST() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  await disconnectCalendar(ctx.userId);
  return NextResponse.json({ ok: true });
}
