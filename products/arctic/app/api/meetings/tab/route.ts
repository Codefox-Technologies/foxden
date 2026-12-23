import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { startTabCapture } from "@/lib/tab-capture/handlers";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return startTabCapture(ctx, req);
}
