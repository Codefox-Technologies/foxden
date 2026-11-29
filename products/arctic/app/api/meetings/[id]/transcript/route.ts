import { NextResponse } from "next/server";
import { canViewMeetingById, listTranscriptAfter } from "@/lib/db";
import { getSessionCtx } from "@/lib/auth";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Hard ceiling on one page, whatever the caller asks for. */
const MAX_LIMIT = 500;

/**
 * Incremental transcript read: the segments newer than a cursor.
 *
 * This exists because a live call appends every ~15s, and the only way to see
 * new lines used to be re-reading the whole meeting — so the cost of one
 * utterance grew with the length of the call, and an hour-long meeting spent
 * its second half re-sending its first half over and over. Here the response
 * tracks what actually arrived.
 *
 * `after` is the monotonic row cursor from a previous response (`lastSeq`), or
 * 0 to read from the start. `complete` is false when the page hit `limit`, so a
 * client catching up after a disconnect knows to ask again rather than
 * stopping one page short with a silent hole in the transcript.
 *
 * Authorization uses `canViewMeetingById` rather than `getMeeting`: the latter
 * loads every segment through `withSegments`, which would reintroduce exactly
 * the full-transcript read this endpoint exists to avoid. The visibility rule
 * is the same one the list and detail reads apply — org-visible meetings plus
 * the viewer's own private ones — and a meeting the viewer can't see is a 404,
 * not a 403, so this can't be used to probe which meeting ids exist.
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

  // Floor of 1: `?limit=0.5` used to floor to 0 here while the DB layer fell
  // back to its own default, so `complete` was computed against a limit nobody
  // used and stayed false forever — spinning the client's drain loop.
  const limitRaw = Number(url.searchParams.get("limit"));
  const limit = Number.isFinite(limitRaw) && limitRaw > 0
    ? Math.max(1, Math.min(Math.floor(limitRaw), MAX_LIMIT))
    : MAX_LIMIT;

  const { segments, lastSeq } = await listTranscriptAfter(id, after, limit);

  return NextResponse.json(
    { segments, lastSeq, complete: segments.length < limit },
    {
      headers: {
        // Per-viewer and time-sensitive: a shared cache must never hand one
        // org's transcript window to another viewer.
        "Cache-Control": "private, no-store",
      },
    },
  );
}
