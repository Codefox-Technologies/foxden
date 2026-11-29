import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { getCorrectionsRoute, undoCorrectionRoute } from "@/lib/meeting-handlers";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * The meeting's transcript-corrections layer (ARC-162): the names and terms
 * the local LLM pass fixed after the call. Anyone who can see the meeting
 * reads them; only the owner undoes one. The rules are in
 * lib/meeting-handlers.ts, shared with the MCP tools.
 */
export async function GET(_req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  return getCorrectionsRoute(ctx, id);
}

/** Undo one correction: `{ correctionId }`. Flips `applied` to `undone`; the word goes back to what was heard. */
export async function POST(req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  return undoCorrectionRoute(ctx, req, id);
}
