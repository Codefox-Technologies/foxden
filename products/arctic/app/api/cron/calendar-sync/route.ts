import { NextResponse } from "next/server";
import { sameSecret } from "@/lib/secret-compare";
import { calendarSyncTick } from "@/lib/calendar-sync-loop";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The app runs the same tick itself every minute; this stays for a host cron that still calls it, and both
 * share one gate (`skipped: true`). Outside the session proxy, so it is gated here by `X-Cron-Secret` and
 * refuses to run when no secret is set.
 */
async function handle(req: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET not configured" }, { status: 503 });
  if (!sameSecret(req.headers.get("x-cron-secret") ?? "", secret)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const result = await calendarSyncTick();
  return NextResponse.json(result);
}

export const GET = handle;
export const POST = handle;
