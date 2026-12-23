import { and, asc, eq } from "drizzle-orm";
import { backstageOpen, env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { jobOutbox } from "@/lib/db/schema";

/**
 * Reads done `email.send` jobs from the outbox, not memory: the worker may run in its own process. Messages
 * appear only after the worker drains them. DELETE removes the done rows only.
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
