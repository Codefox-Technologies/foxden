import { NextResponse } from "next/server";
import { getMeeting } from "@/lib/db";
import { getSessionCtx } from "@/lib/auth";
import { proxyMeetingRecording } from "@/lib/recording-proxy";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** The path-traversal guard is in `proxyMeetingRecording`, which the public share-link route uses too. */
export async function GET(req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const meeting = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!meeting) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return proxyMeetingRecording(meeting, req);
}
