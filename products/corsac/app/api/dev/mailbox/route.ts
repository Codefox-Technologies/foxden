import { and, asc, eq } from "drizzle-orm";
import { backstageOpen, env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { jobOutbox } from "@/lib/db/schema";

/**
 * Dev-only window into the suppressed-send mailbox (E2E_BACKSTAGE=1 with
 * EMAIL_BACKEND=none).
 * The e2e suite reads invite links here. A completed `email.send` job's
 * payload IS the MailMessage, so the mailbox reads done jobs from the
 * shared outbox — the worker runs in its own process, and an in-memory
 * array would only ever show this process's sends. Messages therefore
 * appear only after the worker drains email.send jobs — sending is
 * asynchronous. DELETE clears the mailbox by removing the done rows
 * (dev backend only; pending/failed jobs are untouched).
 */

export const dynamic = "force-dynamic";

const drained = and(eq(jobOutbox.kind, "email.send"), eq(jobOutbox.status, "done"));

/** Shut unless the e2e backstage is opted into (`backstageOpen`): a 404, so a real install shows no such route. */
function forbidden(): Response | null {
  return backstageOpen(env()) ? null : new Response(null, { status: 404 });
}

export async function GET() {
  const denied = forbidden();
  if (denied) return denied;
  const rows = await db
    .select({ payload: jobOutbox.payload })
    .from(jobOutbox)
    .where(drained)
    .orderBy(asc(jobOutbox.createdAt), asc(jobOutbox.id));
  return Response.json({ messages: rows.map((r) => r.payload) });
}

export async function DELETE() {
  const denied = forbidden();
  if (denied) return denied;
  await db.delete(jobOutbox).where(drained);
  return Response.json({ ok: true });
}
