import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { activityPage } from "@/lib/activity";

export const dynamic = "force-dynamic";

/** For the people who manage Arctic only; a member's request is refused, not emptied. */
export async function GET(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.role !== "admin") return NextResponse.json({ error: "Managers only" }, { status: 403 });
  const before = new URL(req.url).searchParams.get("before");
  return NextResponse.json(await activityPage(ctx.orgId, before));
}
