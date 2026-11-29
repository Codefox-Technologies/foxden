import { NextResponse } from "next/server";
import { getMeeting, upsertMeeting } from "@/lib/db";
import { getSessionCtx } from "@/lib/auth";
import { stopBot } from "@/lib/bot";
import { recordingControlRoute } from "@/lib/meeting-handlers";
import { redispatchMeeting } from "@/lib/meeting-dispatch";
import { publish } from "@/lib/live";
import { isActive } from "@/lib/types";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Manual control over a meeting's bot, for when it doesn't sort itself out: a
 * join that wedged in the green room, a bot still sitting in a call everyone
 * left, or one refused for a reason that has since been fixed. Without these the
 * only way out is the worker's own hard cap, hours later.
 *
 *   DELETE  → pull the bot out and settle the meeting
 *   POST    → send a fresh bot to the same link
 */

/** Stop the bot. Ends as `done` if it recorded anything, `failed` if it never got in. */
export async function DELETE(_req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const meeting = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!meeting) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // Idempotent — if the bot already finished (natural end, a race with the
  // worker's own settle, or the user clicked twice), the intent is satisfied.
  // A 409 here reads to the UI as "stop failed" and shows a red banner even
  // though the bot IS gone; return the current row instead so the client
  // just refreshes and moves on.
  if (!isActive(meeting.status)) {
    return NextResponse.json({ meeting, alreadyFinished: true });
  }

  if (meeting.botId) await stopBot(meeting.botId, meeting.botOrigin);

  // Settle it here rather than waiting for the worker's callback: the point of
  // stopping is that the bot may be wedged, and a wedged worker is exactly the
  // one that won't report. A late callback lands on a terminal row and the
  // handlers already tolerate that.
  const recorded = meeting.transcript.length > 0;
  const stopped = await upsertMeeting({
    ...meeting,
    status: recorded ? "done" : "failed",
    failureReason: recorded ? meeting.failureReason : "Stopped before the bot joined.",
  });
  publish(ctx.orgId, { topic: "meeting", id });
  return NextResponse.json({ meeting: stopped });
}

/**
 * Send a fresh bot to the same link. The old bot is stopped first — a wedged one
 * still holds a concurrency slot, and the box only has so many.
 */
export async function POST(req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  // Optional `{ passcode }`: the Zoom passcode the failure banner asked for.
  // The body is optional — every older caller posts nothing.
  const body = (await req.json().catch(() => null)) as { passcode?: unknown } | null;
  const meeting = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!meeting) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // An imported meeting has no call to join: it was made from a recording.
  if (meeting.source === "import") {
    return NextResponse.json({ error: "This meeting was imported from a recording." }, { status: 409 });
  }

  // The rules (demo refusal, rejoin window, the sweep's dispatch claim, stopping
  // the old bot) live in lib/meeting-dispatch.ts, shared with retry_meeting_bot.
  const result = await redispatchMeeting(ctx, meeting, body?.passcode);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ meeting: result.meeting });
}

/**
 * Start/stop the in-call screen recorder: the UI's record button. Body:
 * `{ recording: "start" | "stop" }`. The rules are `recordingControlRoute`
 * (lib/meeting-handlers.ts), shared with the set_meeting_recording tool.
 */
export async function PATCH(req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  return recordingControlRoute(ctx, req, id);
}
