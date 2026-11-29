import { NextResponse } from "next/server";
import { getMeeting } from "@/lib/db";
import { getSessionCtx } from "@/lib/auth";
import { canEnhanceMeeting } from "@/lib/access-ui";
import { enqueueEnhance } from "@/lib/enhance-queue";
import { NOTHING_TO_ENHANCE } from "@/lib/enhance-readiness";
import { listMembers } from "@/lib/members";
import { isNoteTemplateId, NOTE_TEMPLATES } from "@/lib/note-templates";
import type { Meeting } from "@/lib/types";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Queue AI enhancement for a meeting. The work itself (minutes of model calls)
 * runs in the background queue (lib/enhance-queue) — this route only authorizes
 * and enqueues, returning the meeting with `enhancement: { state: "queued" }`.
 * Progress and the finished notes reach the client over the realtime channel.
 *
 * Anyone who can see the meeting may write its first summary; once one exists,
 * only the owner may re-run it (`canEnhanceMeeting`). A re-run replaces the
 * notes for everyone and brings back what the owner removed from them.
 *
 * An optional JSON body `{ templateId }` picks the note template
 * (lib/note-templates.ts). On a meeting that already has a summary it rewrites
 * the notes only, so the summary, its ticks and the CRM's copy stay. No body
 * is a plain run in whatever template the meeting already has.
 */
export async function POST(req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const meeting = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!meeting) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!canEnhanceMeeting(meeting, ctx.userId)) {
    const owner = await ownerName(meeting, ctx.orgId);
    return NextResponse.json(
      { error: `Only ${owner} can re-run Enhance on this meeting: it replaces the notes and summary for everyone.` },
      { status: 403 },
    );
  }

  // Empty or unreadable is "no template": every caller before templates sent no body.
  const body = (await req.json().catch(() => null)) as { templateId?: unknown } | null;
  const templateId = body?.templateId ?? undefined;
  if (templateId !== undefined && !isNoteTemplateId(templateId)) {
    return NextResponse.json(
      { error: `Unknown note template. Use one of: ${NOTE_TEMPLATES.map((t) => t.id).join(", ")}.` },
      { status: 400 },
    );
  }

  const queued = templateId
    ? await enqueueEnhance(id, { templateId, notesOnly: true })
    : await enqueueEnhance(id);
  if (!queued) {
    return NextResponse.json(
      { error: NOTHING_TO_ENHANCE, code: "no_transcript" },
      { status: 422 },
    );
  }
  return NextResponse.json({ meeting: queued });
}

/**
 * The owner as their colleagues know them, so the refusal says who to ask.
 * Best effort: a failed or empty member read still refuses, just less helpfully.
 */
async function ownerName(meeting: Meeting, orgId: string): Promise<string> {
  const members = await listMembers(orgId).catch(() => []);
  const owner = members.find((m) => m.id === meeting.createdBy);
  const name = owner?.name?.trim() || owner?.email;
  return name ? `the owner, ${name},` : "the owner";
}
