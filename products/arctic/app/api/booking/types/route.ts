import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { createBookingTypeRoute } from "@/lib/booking-handlers";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return createBookingTypeRoute(ctx, req);
}
