import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { botOperatorRefusal } from "@/lib/bot-operator";

export const dynamic = "force-dynamic";

/**
 * nginx `auth_request` calls this before proxying `/bot-connect/` to noVNC, so the raw browser stream is
 * admin-only. The session cookie comes with the WebSocket handshake too.
 */
export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return new NextResponse(null, { status: 401 });
  if (ctx.role !== "admin") return new NextResponse(null, { status: 403 });
  // The live browser is the bot's signed-in session: same rule as /api/connect.
  if (await botOperatorRefusal(ctx)) return new NextResponse(null, { status: 403 });
  return new NextResponse(null, { status: 200 });
}
