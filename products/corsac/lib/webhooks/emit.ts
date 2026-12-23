import { canView } from "@codefox/shared/access";
import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { users, webhooks } from "@/lib/db/schema";
import { ladderVisibility } from "@/lib/documents/visibility";
import { enqueueJob } from "@/lib/jobs/service";
import { playgroundOn } from "@/lib/playground";

/**
 * Call it inside the transition's transaction, so the delivery jobs commit or roll back with it. A delivery
 * failure only ever fails the delivery job.
 */

const DELIVER_MAX_ATTEMPTS = 8;

export async function emitWebhookEvent(
  tx: DbOrTx,
  event: string,
  doc: { id: string; title: string; testMode: boolean; ownerId: string | null; visibility: string },
  extras: Record<string, unknown> = {},
  opts: { occurrence?: string } = {},
): Promise<void> {
  // Not even one registered before the mode was on.
  if (playgroundOn()) return;
  const subscribed = (
    await tx
      .select({ webhook: webhooks, registrant: users })
      .from(webhooks)
      .leftJoin(users, eq(users.id, webhooks.createdBy))
      .where(eq(webhooks.enabled, true))
  ).filter(({ webhook, registrant }) => webhook.events.includes(event) && mayHear(doc, webhook.createdBy, registrant));
  if (subscribed.length === 0) return;

  const payload = {
    event,
    timestamp: new Date().toISOString(),
    documentId: doc.id,
    title: doc.title,
    ...(doc.testMode ? { test_mode: true } : {}),
    ...extras,
  };
  // recipient.* events are keyed per recipient. A delegated row is a new person on the same recipientId, so
  // `occurrence` keys their events apart from the delegator's.
  const discriminator =
    (typeof extras.recipientId === "string" ? extras.recipientId : "") + (opts.occurrence ? `:${opts.occurrence}` : "");
  for (const { webhook: w } of subscribed) {
    await enqueueJob(tx, "webhook.deliver", { webhookId: w.id, event, payload }, {
      idempotencyKey: `wh:${w.id}:${event}:${doc.id}:${discriminator}`,
      maxAttempts: DELIVER_MAX_ATTEMPTS,
    });
  }
}

/**
 * A webhook hears only what the person or agent who registered it may see, by their role today. One switched
 * off hears nothing. A webhook with no registrant hears what the whole organisation sees, never private paper.
 */
function mayHear(
  doc: { ownerId: string | null; visibility: string },
  createdBy: string | null,
  registrant: { id: string; role: "admin" | "member"; deactivatedAt: Date | null } | null,
): boolean {
  const item = { visibility: ladderVisibility(doc), ownerId: doc.ownerId };
  if (createdBy === null) return item.visibility !== "private";
  if (!registrant || registrant.deactivatedAt) return false;
  return canView(item, { id: registrant.id, role: registrant.role }, "private");
}
