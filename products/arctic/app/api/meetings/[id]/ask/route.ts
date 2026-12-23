import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { askMeetingRoute } from "@/lib/meeting-handlers";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

/**
 * The answer is a `text/plain` body; errors are JSON, and the client branches on content-type. Off while
 * `ASSISTANT_CHAT_URL` hands questions to another chat, so a stale tab or a script cannot reach it either.
 */
export async function POST(req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  return askMeetingRoute(ctx, req, id);
}
