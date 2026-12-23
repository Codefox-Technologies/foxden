import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { redactMeetingRoute } from "@/lib/meeting-handlers";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  return redactMeetingRoute(ctx, req, id);
}
