import { NextRequest, NextResponse } from "next/server";
import { handleArcticMeetingWebhook } from "../arctic-meeting";

export const runtime = "nodejs";

/** Compatibility alias; both routes share the same source and dedupe key. */
export async function POST(req: NextRequest): Promise<NextResponse> {
  return handleArcticMeetingWebhook(req);
}
