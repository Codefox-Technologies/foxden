import { NextResponse } from "next/server";
import { canViewMeetingById, listTranscriptAfter } from "@/lib/db";
import { getSessionCtx } from "@/lib/auth";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const MAX_LIMIT = 500;

/**
 * The segments after a cursor (`lastSeq`), so a live append does not re-read the whole transcript. `complete`
 * is false when the page hit `limit`: the client must ask again or it has a hole.
 * Authorized with `canViewMeetingById`, because `getMeeting` loads every segment. A meeting the viewer cannot
 * see is a 404, not a 403, so ids cannot be probed.
 */
export async function GET(req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  if (!(await canViewMeetingById(id, ctx.orgId, ctx.userId, ctx.email, ctx.role))) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const url = new URL(req.url);
  const afterRaw = Number(url.searchParams.get("after"));
  const after = Number.isFinite(afterRaw) && afterRaw > 0 ? Math.floor(afterRaw) : 0;

  // Floor of 1: a limit of 0 falls back to the database layer's default, `complete` then stays false for ever
  // and the client's drain loop spins.
  const limitRaw = Number(url.searchParams.get("limit"));
  const limit = Number.isFinite(limitRaw) && limitRaw > 0
    ? Math.max(1, Math.min(Math.floor(limitRaw), MAX_LIMIT))
    : MAX_LIMIT;

  const { segments, lastSeq } = await listTranscriptAfter(id, after, limit);

  return NextResponse.json(
    { segments, lastSeq, complete: segments.length < limit },
    {
      headers: {
        // A shared cache must never hand one org's transcript to another viewer.
        "Cache-Control": "private, no-store",
      },
    },
  );
}
