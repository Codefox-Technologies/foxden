import { NextResponse } from "next/server";
import { sameSecret } from "@/lib/secret-compare";
import { crmDestination } from "@/lib/crm-notify";
import { enqueueCrmBackfill, kickCrmDrain } from "@/lib/crm-outbox";
import { kickBookingLeads, requeueFailedBookingLeads } from "@/lib/booking";
import { dbConfigured } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** That exists: 2026-02-30 does not. */
function isDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/**
 * Queues every meeting shared with the org that has notes, for a CRM connected late. It only queues, so it
 * answers fast; the outbox sends in bounded passes. Running it again is harmless: the receiver dedupes on
 * content.
 * Gated by `X-Cron-Secret`, and refused (503) while CRON_SECRET is unset.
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
  const bookings = await requeueFailedBookingLeads(since);
  kickCrmDrain();
  kickBookingLeads();
  return NextResponse.json({ enqueued, bookings });
}

export const GET = handle;
export const POST = handle;
