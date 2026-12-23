import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { deliveries, destinations, responses } from "@/lib/db/schema";

/**
 * Read helpers for the responses screens' figures and a response's own
 * deliveries. Counted over submitted and edited responses only (never
 * drafts), the same population `responseFilterConditions` lists.
 */
export interface ResponseCounts {
  /** Not deleted: what the "All" view lists. */
  total: number;
  /** Not deleted, submitted in the last 7 days. */
  lastWeek: number;
  /** Not deleted and flagged: what "Suspected spam" lists. */
  spam: number;
  /** Deleted (by the respondent or an operator) and still restorable: what "Deleted" lists. */
  deleted: number;
}

export async function countResponses(formId: string): Promise<ResponseCounts> {
  const [row] = await db
    .select({
      total: sql<number>`count(*) filter (where ${responses.deletedAt} is null)::int`,
      lastWeek: sql<number>`count(*) filter (where ${responses.deletedAt} is null and ${responses.submittedAt} > now() - interval '7 days')::int`,
      spam: sql<number>`count(*) filter (where ${responses.deletedAt} is null and ${responses.suspectedSpam})::int`,
      deleted: sql<number>`count(*) filter (where ${responses.deletedAt} is not null)::int`,
    })
    .from(responses)
    .where(and(eq(responses.formId, formId), inArray(responses.status, ["submitted", "edited"])));
  return row ?? { total: 0, lastWeek: 0, spam: 0, deleted: 0 };
}

interface ResponseDelivery {
  id: string;
  /** The destination's kind: email_notify, auto_reply, webhook, fennec. */
  destinationType: string;
  /** response.submitted, response.deleted, ... */
  event: string;
  /** pending, running, delivered, failed, dead, cancelled. */
  status: string;
  attempts: number;
  lastStatusCode: number | null;
  /** Why it did not go out, as stored; `deliveryReason` says it in words. */
  lastError: string | null;
  updatedAt: Date;
}

/** One response's deliveries across the form's destinations, newest first. */
export async function listResponseDeliveries(formId: string, responseId: string): Promise<ResponseDelivery[]> {
  return db
    .select({
      id: deliveries.id,
      destinationType: destinations.type,
      event: deliveries.event,
      status: deliveries.status,
      attempts: deliveries.attempts,
      lastStatusCode: deliveries.lastStatusCode,
      lastError: deliveries.lastError,
      updatedAt: deliveries.updatedAt,
    })
    .from(deliveries)
    .innerJoin(destinations, eq(deliveries.destinationId, destinations.id))
    .where(and(eq(destinations.formId, formId), eq(deliveries.responseId, responseId)))
    .orderBy(desc(deliveries.createdAt), desc(deliveries.id));
}
