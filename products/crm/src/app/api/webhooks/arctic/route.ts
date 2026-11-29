import { NextRequest, NextResponse } from "next/server";
import { handleArcticMeetingWebhook } from "../arctic-meeting";

export const runtime = "nodejs";

/** Canonical Arctic meeting-completed receiver. */
export async function POST(req: NextRequest): Promise<NextResponse> {
  return handleArcticMeetingWebhook(req);
}
