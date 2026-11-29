import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { botOperatorRefusal } from "@/lib/bot-operator";

export const dynamic = "force-dynamic";

/**
 * Auth gate for the live noVNC bot-connect stream. nginx `auth_request` calls
 * this before proxying `/bot-connect/` to noVNC, so the raw browser stream sits
 * behind the same Google SSO session as the rest of the app — admin-only, since
 * connecting the bot's Google account is an admin action. The session cookie
 * rides along on every same-origin request (including the WebSocket handshake),
 * so SSO covers the stream without a separate password. 200 = allow, 401/403 =
 * deny; no body needed.
 */
export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return new NextResponse(null, { status: 401 });
  if (ctx.role !== "admin") return new NextResponse(null, { status: 403 });
  // The live browser is the bot's signed-in session: same rule as /api/connect.
  if (await botOperatorRefusal(ctx)) return new NextResponse(null, { status: 403 });
  return new NextResponse(null, { status: 200 });
}
