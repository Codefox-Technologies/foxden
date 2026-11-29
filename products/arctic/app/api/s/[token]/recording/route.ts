import { NextResponse } from "next/server";
import { isLinkLive } from "@codefox/shared/access";
import { getMeetingById } from "@/lib/db";
import { resolveMeetingLink } from "@/lib/meeting-links";
import { proxyMeetingRecording } from "@/lib/recording-proxy";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string }> };

/**
 * The recording behind a public meeting share link — token-scoped, no session.
 * The link IS the authorization: resolve it, confirm it is live, then hand off
 * to the same proxy the session route uses. A dead link (missing, revoked,
 * expired) 404s, so a stale URL never confirms a meeting exists.
 */
export async function GET(req: Request, { params }: Ctx) {
  const { token } = await params;
  const resolved = await resolveMeetingLink(token);
  if (!resolved || !isLinkLive({ token, expiresAt: resolved.link.expiresAt }, Date.now())) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const meeting = await getMeetingById(resolved.meetingId);
  if (!meeting) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return proxyMeetingRecording(meeting, req);
}
