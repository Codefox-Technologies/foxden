import { NextResponse } from "next/server";
import { sameSecret } from "@/lib/secret-compare";
import { calendarSyncTick } from "@/lib/calendar-sync-loop";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Calendar auto-join tick, from outside. The app runs the same tick itself
 * every minute (lib/calendar-sync-loop.ts), so no install needs this; it stays
 * for a host cron that still calls it (`foxden init` installs one), and the two
 * share one gate: a call that lands just after the app's own run answers
 * `skipped: true`. Called with a shared secret, NOT a user session, so it's
 * exempt from the auth middleware and gated here by `X-Cron-Secret`. Refuses to
 * run if no secret is configured (so the endpoint is never left open).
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
