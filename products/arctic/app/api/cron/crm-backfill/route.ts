import { NextResponse } from "next/server";
import { sameSecret } from "@/lib/secret-compare";
import { crmDestination } from "@/lib/crm-notify";
import { enqueueCrmBackfill, kickCrmDrain } from "@/lib/crm-outbox";
import { dbConfigured } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** A calendar day, YYYY-MM-DD, that exists (2026-02-30 does not). */
function isDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/**
 * Send the CRM every meeting it should already hold. Run once by hand after
 * pointing the bridge at a receiver (Acme meet at AcmeCRM): the push only
 * ever sent meetings as they were enhanced, so history from before the bridge,
 * or from while the receiver was down, never arrived.
 *
 * Queues `meeting.enhanced` for every meeting shared with the org that has
 * notes, across orgs, optionally only those that started on or after `?since=`
 * (YYYY-MM-DD), and starts a drain. It only queues, so it answers in one
 * statement's time however long the history is; the outbox (lib/crm-outbox.ts)
 * sends them in bounded passes, with its usual retries. Running it again is
 * harmless: the receiver dedupes on content.
 *
 * Gated like the calendar tick: `X-Cron-Secret`, refused (503) while
 * CRON_SECRET is unset, so the endpoint is never left open.
 */
async function handle(req: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET not configured" }, { status: 503 });
  if (!sameSecret(req.headers.get("x-cron-secret") ?? "", secret)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const since = new URL(req.url).searchParams.get("since");
  if (since !== null && !isDay(since)) {
    return NextResponse.json({ error: "since must be a date: YYYY-MM-DD" }, { status: 400 });
  }
  if (!crmDestination()) {
    return NextResponse.json(
      { error: "CRM bridge not configured: set CRM_WEBHOOK_URL and CRM_WEBHOOK_SECRET" },
      { status: 503 },
    );
  }
  if (!dbConfigured()) {
    return NextResponse.json({ error: "The CRM outbox needs a database (DATABASE_URL)" }, { status: 503 });
  }
  const enqueued = await enqueueCrmBackfill({ since });
  kickCrmDrain();
  return NextResponse.json({ enqueued });
}

export const GET = handle;
export const POST = handle;
