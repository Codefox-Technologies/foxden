import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { buildDriveConsentUrl, signState } from "@/lib/calendar";
import { connectDrive } from "@/lib/import/handlers";

export const dynamic = "force-dynamic";

/**
 * Start Google's consent for the Drive import and nothing else (no calendar
 * scopes). It returns through the calendar callback, whose signed state says
 * this was the Drive grant.
 */
export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const refused = connectDrive();
  if (refused) return refused;
  return NextResponse.redirect(buildDriveConsentUrl(signState(ctx.userId, "google", "drive")));
}
