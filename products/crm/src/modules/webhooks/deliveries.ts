import { and, asc, count, desc, eq, gte } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { webhookDeliveries } from "@/db/schema";

/**
 * What Settings, Webhooks reads (and `list_webhook_deliveries`): one page of inbound deliveries, newest first, under
 * the status and source filters; how many match; every source that ever posted; and the last seven days per source and
 * status for the chart. The source filter applies to the week too, or the chart draws every source above a table
 * showing one; the status filter does not, because the outcome bars ARE the split.
 */
export const WEBHOOK_DELIVERY_STATUSES = ["pending", "processed", "skipped", "failed"] as const;
export type WebhookDeliveryStatus = (typeof WEBHOOK_DELIVERY_STATUSES)[number];

export async function listWebhookDeliveries(
  db: DbOrTx,
  input: { status?: WebhookDeliveryStatus; source?: string; limit: number; offset: number },
) {
  const where = and(
    input.status ? eq(webhookDeliveries.status, input.status) : undefined,
    input.source ? eq(webhookDeliveries.source, input.source) : undefined,
  );
  // The window the chart answers over. Seven days is what makes "CloudTalk has
  // a red column" a fact about now rather than about the whole table's history.
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const [rows, [totals], sources, week] = await Promise.all([
    db
      .select()
      .from(webhookDeliveries)
      .where(where)
      .orderBy(desc(webhookDeliveries.receivedAt), desc(webhookDeliveries.id))
      .limit(input.limit)
      .offset(input.offset),
    db.select({ total: count() }).from(webhookDeliveries).where(where),
    db.selectDistinct({ source: webhookDeliveries.source }).from(webhookDeliveries).orderBy(asc(webhookDeliveries.source)),
    db
      .select({ source: webhookDeliveries.source, status: webhookDeliveries.status, n: count() })
      .from(webhookDeliveries)
      .where(and(gte(webhookDeliveries.receivedAt, since), input.source ? eq(webhookDeliveries.source, input.source) : undefined))
      .groupBy(webhookDeliveries.source, webhookDeliveries.status),
  ]);
  return { rows, total: totals?.total ?? 0, sources: sources.map((s) => s.source), week };
}
