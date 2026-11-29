import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { failuresRoute } from "@/lib/settings-handlers";

export const dynamic = "force-dynamic";

/**
 * The failure report: the org's most recent failed meetings, and how many of
 * each cause they were. Admin-only. The rules are `failuresRoute`
 * (lib/settings-handlers.ts), shared with the get_meeting_failures tool.
 */
export async function GET(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return failuresRoute(ctx, req);
}
