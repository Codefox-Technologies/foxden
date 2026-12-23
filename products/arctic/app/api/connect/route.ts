import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { connectActionRoute, connectStatusRoute } from "@/lib/bot-connect";

export const dynamic = "force-dynamic";

export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return connectStatusRoute(ctx);
}

export async function POST(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return connectActionRoute(ctx, req);
}
