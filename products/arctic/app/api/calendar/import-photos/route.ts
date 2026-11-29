import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { importPhotosRoute } from "@/lib/calendar-handlers";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * On-demand teammate-photo import from the caller's Google or Microsoft
 * directory. The rules are `importPhotosRoute` (lib/calendar-handlers.ts),
 * shared with the import_teammate_photos tool.
 */
export async function POST() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return importPhotosRoute(ctx);
}
