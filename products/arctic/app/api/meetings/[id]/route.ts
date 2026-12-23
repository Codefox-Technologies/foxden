import { NextResponse } from "next/server";
import { deleteMeeting, getMeeting } from "@/lib/db";
import { getSessionCtx } from "@/lib/auth";
import { recordActivity } from "@/lib/activity";
import { publish } from "@/lib/live";
import { canManageMeeting } from "@/lib/access-ui";
import { isActive } from "@/lib/types";
import { TAB_STOP_FIRST } from "@/lib/tab-capture/words";
import { deleteMeetingRecordings } from "@/lib/recording-proxy";
import { notifyCrmDeleted } from "@/lib/crm-notify";
import { patchMeetingRoute } from "@/lib/meeting-handlers";
import { cancelImport } from "@/lib/import/queue";
import { removeMeetingDir } from "@/lib/import/scratch";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const meeting = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!meeting) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ meeting });
}

export async function PATCH(req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  return patchMeetingRoute(ctx, req, id);
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  // Only delete what the caller can see.
  const meeting = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!meeting) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // Seeing an org-visible meeting is not a licence to destroy it for everyone.
  if (!canManageMeeting(meeting, ctx.userId)) {
    return NextResponse.json(
      { error: "Only the owner can delete this meeting" },
      { status: 403 }
    );
  }
  if (isActive(meeting.status)) {
    return NextResponse.json(
      { error: meeting.source === "tab" ? TAB_STOP_FIRST : "Stop the bot before deleting a live meeting" },
      { status: 409 }
    );
  }
  // An import still running stops here. Removing its scratch files is best effort: the boot sweep is the
  // backstop.
  if (meeting.import) {
    cancelImport(id);
    await removeMeetingDir(id).catch(() => {});
  }
  await deleteMeeting(id, ctx.orgId);
  await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "meeting.deleted", subjectType: "meeting", subjectId: id });
  // Best effort: the orphan sweep removes what this misses.
  await deleteMeetingRecordings(meeting);
  publish(ctx.orgId, { topic: "meetings" });
  void notifyCrmDeleted(meeting).catch((e) => {
    console.error(`[crm-notify] withdrawal threw for meeting=${id}: ${e instanceof Error ? e.message : "failed"}`);
  });
  return NextResponse.json({ ok: true });
}
