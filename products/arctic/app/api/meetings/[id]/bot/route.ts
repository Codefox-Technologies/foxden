import { NextResponse } from "next/server";
import { getMeeting, upsertMeeting } from "@/lib/db";
import { getSessionCtx } from "@/lib/auth";
import { stopBot } from "@/lib/bot";
import { recordingControlRoute } from "@/lib/meeting-handlers";
import { redispatchMeeting } from "@/lib/meeting-dispatch";
import { publish } from "@/lib/live";
import { isActive } from "@/lib/types";
import { finishTabCapture } from "@/lib/tab-capture/handlers";
import { TAB_NO_BOT } from "@/lib/tab-capture/words";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Ends as `done` if it recorded anything, `failed` if it never got in. */
export async function DELETE(_req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const meeting = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!meeting) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // Idempotent: a 409 for a bot that already finished would show as "stop failed" though the bot is gone.
  if (!isActive(meeting.status)) {
    return NextResponse.json({ meeting, alreadyFinished: true });
  }

  // A tab meeting has no bot: ending it is its owner's call, and the page stops capturing at its next heartbeat.
  if (meeting.source === "tab") {
    if (meeting.createdBy !== ctx.userId) {
      return NextResponse.json({ error: "Only the person transcribing can stop it" }, { status: 403 });
    }
    await finishTabCapture(meeting, "person");
    return NextResponse.json({ meeting: (await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role)) ?? meeting });
  }

  if (meeting.botId) await stopBot(meeting.botId, meeting.botOrigin);

  // Settle it here rather than wait for the worker: a wedged worker is the one that will not report. The
  // handlers tolerate a late callback on a terminal row.
  const recorded = meeting.transcript.length > 0;
  const stopped = await upsertMeeting({
    ...meeting,
    status: recorded ? "done" : "failed",
    failureReason: recorded ? meeting.failureReason : "Stopped before the bot joined.",
  });
  publish(ctx.orgId, { topic: "meeting", id });
  return NextResponse.json({ meeting: stopped });
}

/** The old bot is stopped first: a wedged one still holds a concurrency slot. */
export async function POST(req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  // Optional `{ passcode }`: the Zoom passcode the failure banner asked for.
  const body = (await req.json().catch(() => null)) as { passcode?: unknown } | null;
  const meeting = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!meeting) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // An imported meeting has no call to join.
  if (meeting.source === "import") {
    return NextResponse.json({ error: "This meeting was imported from a recording." }, { status: 409 });
  }
  if (meeting.source === "tab") return NextResponse.json({ error: TAB_NO_BOT }, { status: 409 });

  const result = await redispatchMeeting(ctx, meeting, body?.passcode);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ meeting: result.meeting });
}

export async function PATCH(req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  return recordingControlRoute(ctx, req, id);
}
