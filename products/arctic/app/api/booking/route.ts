import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { bookingOverviewRoute } from "@/lib/booking-handlers";

export const dynamic = "force-dynamic";

export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return bookingOverviewRoute(ctx);
}
