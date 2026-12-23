import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { cancelBookingRoute } from "@/lib/booking-handlers";

export const dynamic = "force-dynamic";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  return cancelBookingRoute(ctx, id);
}
