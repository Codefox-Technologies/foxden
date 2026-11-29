import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { askMeetingRoute } from "@/lib/meeting-handlers";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

/**
 * Answer a question about a meeting from its transcript, recap, notes, series
 * history, and the chat so far. POST { question, history? }.
 *
 * Replies as a `text/plain` body, one flush (Codefox Admin's gateway does not
 * stream), which the client reads as a stream. Errors keep the JSON shape; the
 * client branches on content-type.
 *
 * Off while the install hands questions to another chat (`ASSISTANT_CHAT_URL`,
 * lib/assistant.ts): one assistant, one chat, so the in-app one stops answering
 * rather than staying reachable by a stale tab or a script.
 *
 * The rules are `askMeetingRoute` (lib/meeting-handlers.ts), shared with the
 * ask_meeting tool.
 */
export async function POST(req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  return askMeetingRoute(ctx, req, id);
}
