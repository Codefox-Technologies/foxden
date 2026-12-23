import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { getCorrectionsRoute, undoCorrectionRoute } from "@/lib/meeting-handlers";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Anyone who can see the meeting reads its corrections; only the owner undoes one. */
export async function GET(_req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  return getCorrectionsRoute(ctx, id);
}

export async function POST(req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  return undoCorrectionRoute(ctx, req, id);
}
