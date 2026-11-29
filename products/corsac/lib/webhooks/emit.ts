import { canView } from "@codefox/shared/access";
import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { users, webhooks } from "@/lib/db/schema";
import { ladderVisibility } from "@/lib/documents/visibility";
import { enqueueJob } from "@/lib/jobs/service";
import { playgroundOn } from "@/lib/playground";

/**
 * Lifecycle emission: called INSIDE the transition's transaction so the
 * delivery jobs commit (or roll back) with the domain write. With zero
 * subscribed webhooks this is a no-op — emission never blocks a lifecycle,
 * and a delivery failure only ever fails the delivery job.
 */

const DELIVER_MAX_ATTEMPTS = 8;

export async function emitWebhookEvent(
  tx: DbOrTx,
  event: string,
  doc: { id: string; title: string; testMode: boolean; ownerId: string | null; visibility: string },
  extras: Record<string, unknown> = {},
): Promise<void> {
  // The playground calls no webhook, even one registered before the mode was on.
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
  // recipient.* events fire once per recipient — the recipientId keys them
  // apart (two signers signing = two events). Document events use "".
  const discriminator = typeof extras.recipientId === "string" ? extras.recipientId : "";
  for (const { webhook: w } of subscribed) {
    await enqueueJob(tx, "webhook.deliver", { webhookId: w.id, event, payload }, {
      idempotencyKey: `wh:${w.id}:${event}:${doc.id}:${discriminator}`,
      maxAttempts: DELIVER_MAX_ATTEMPTS,
    });
  }
}

/**
 * A webhook hears what the person or agent who registered it may see, the way
 * a key reaches only its creator's paper (every webhook, Fennec's
 * included, was sent every document, private ones too). The ladder is read with
 * the registrant's role today, so a demotion narrows what their webhook hears
 * from the next event on. A registrant switched off hears nothing, like their
 * keys. A webhook from before registrants were recorded (0023) has none: it
 * keeps what the whole organisation sees and loses private paper.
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
