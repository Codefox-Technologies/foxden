import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { deleteBookingTypeRoute, updateBookingTypeRoute } from "@/lib/booking-handlers";

export const dynamic = "force-dynamic";

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  return updateBookingTypeRoute(ctx, req, id);
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  return deleteBookingTypeRoute(ctx, id);
}
