import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { deleteMeetingRoute, getMeetingRoute, putMeetingRoute } from "@/lib/secret/handlers";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Sealed: the server never sees what is in it. */
export async function GET(_req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return getMeetingRoute(ctx, (await params).id);
}

export async function PUT(req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return putMeetingRoute(ctx, req, (await params).id);
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return deleteMeetingRoute(ctx, (await params).id);
}
