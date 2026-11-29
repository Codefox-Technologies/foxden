import { NextResponse } from "next/server";
import { canViewMeetingById, getTranscriptProtection } from "@/lib/db";
import { getSessionCtx } from "@/lib/auth";
import { transcriptProtectionState } from "@/lib/transcript-protection";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * How this meeting's transcript is held at rest, for the badge on the
 * Transcript tab. Counts of `key_id` only; no text is read or opened.
 * Same visibility rule (and 404 for an unseen id) as the transcript read.
 */
export async function GET(_req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  if (!(await canViewMeetingById(id, ctx.orgId, ctx.userId, ctx.email, ctx.role))) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const counts = await getTranscriptProtection(id);
  const state = counts ? transcriptProtectionState(counts) : "none";
  return NextResponse.json(
    { state, lines: counts?.lines ?? 0, sealed: counts?.sealed ?? 0 },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
