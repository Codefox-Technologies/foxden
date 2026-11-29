import { NextResponse, after } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { dispatchNewMeeting, type NewDispatch } from "@/lib/meeting-dispatch";

export const dynamic = "force-dynamic";

/**
 * Dispatch the Codefox bot to a meeting link.
 * POST { meetingUrl, title?, kind?, visibility?, calendarEventId?, invitedAttendees? }.
 *
 * The rules — URL normalization, the visibility ladder, the org default, the
 * simulated demo — live in `dispatchNewMeeting` (lib/meeting-dispatch.ts),
 * which the MCP tool `dispatch_meeting_bot` calls too.
 */
export async function POST(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let payload: NewDispatch;
  try {
    payload = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const result = await dispatchNewMeeting(ctx, payload, after);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ meeting: result.meeting, simulated: result.simulated });
}
