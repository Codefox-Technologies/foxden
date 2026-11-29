import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { scanRecentMeetings } from "@/lib/glossary-scan";

export const dynamic = "force-dynamic";

/**
 * Learn from the org's recent meetings that were never scanned: how a
 * glossary starts on an install that had meetings before it learned. Each
 * meeting is scanned once, so pressing it twice queues nothing new. Admins only.
 */
export async function POST() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Only a manager can scan meetings for the glossary." }, { status: 403 });
  }
  return NextResponse.json({ queued: await scanRecentMeetings(ctx.orgId) });
}
