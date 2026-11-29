import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { connectActionRoute, connectStatusRoute } from "@/lib/bot-connect";

export const dynamic = "force-dynamic";

/**
 * Proxy between the app's Connect page and the bot-service Connect endpoints
 * (the notetaker's own Google, Zoom and Microsoft accounts). The rules are
 * lib/bot-connect.ts, shared with the notetaker-account MCP tools.
 */

/** GET: connect status (active / connected / noVnc port). */
export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return connectStatusRoute(ctx);
}

/** POST: drive the login session (`start`, `code`, `stop`). */
export async function POST(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return connectActionRoute(ctx, req);
}
