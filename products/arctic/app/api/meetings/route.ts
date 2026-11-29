import { NextResponse } from "next/server";
import { listMeetings } from "@/lib/db";
import { getSessionCtx } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const meetings = await listMeetings(ctx.orgId, ctx.userId, ctx.email, ctx.role);
  return NextResponse.json({ meetings });
}
