import { and, eq, inArray, sql } from "drizzle-orm";
import type { FormDefinition } from "@codefoxai/pampas-core";
import { db, type DbOrTx } from "@/lib/db/client";
import { answers as answersTable, deliveries, deliveryAttempts, type DestinationConfig, destinations, forms, formVersions, recipients, responses } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { writeAudit } from "@/lib/audit/write";
import { notifyForm } from "@/lib/notifications/service";
import { deliverAutoReply } from "./auto-reply";
import { deliverEmailNotify } from "./email-notify";
import { deliverFennec, FennecNoEmail } from "./fennec";
import { type AttemptDetail, DeliveryHttpError, deliverWebhook } from "./webhook";
import type { AnswerLine } from "@/lib/email/templates";
import { MAIL_OFF } from "@/lib/email/transport";

export interface DeliveryContext {
  delivery: typeof deliveries.$inferSelect;
  destination: typeof destinations.$inferSelect;
  form: typeof forms.$inferSelect;
  definition: FormDefinition;
  /** The pinned version the response was submitted against — envelopes carry its number. */
  version: { id: string; number: number };
  response: typeof responses.$inferSelect;
  answers: AnswerLine[];
}

/**
 * The two failures that were the destination's, not the response's: it was off
 * when the job ran, or its receiver said 410. Re-enabling resends both
 * (setDestinationEnabled), along with the dead ones.
 */
export const DESTINATION_DISABLED = "destination disabled";
export const RECEIVER_GONE = "receiver gone (410)";

/** Recipient-subject context (§8): no response and no pinned version — recipient events have neither. */
export interface RecipientDeliveryContext {
  delivery: typeof deliveries.$inferSelect;
  destination: typeof destinations.$inferSelect;
  form: typeof forms.$inferSelect;
  recipient: typeof recipients.$inferSelect;
}

/**
 * Runs one `deliveries` row to completion for its destination, recording a
 * `delivery_attempts` row for every try (success or failure). On failure
 * it rethrows so the worker's `failJob` schedules Corsac's backoff retry
 * (2^attempts minutes, dead at maxAttempts) — this function never retries
 * on its own. `finalAttempt` marks the delivery `dead` (with one
 * `delivery.dead` audit, ruling 6) when this try is the job's last.
 */
export async function runDelivery(deliveryId: string, opts: { finalAttempt?: boolean } = {}): Promise<void> {
  const [delivery] = await db.select().from(deliveries).where(eq(deliveries.id, deliveryId)).limit(1);
  // The recipient FK cascade can erase a delivery while its job is still
  // queued — return quietly; a throw would burn retries chasing a row
  // that is gone for good.
  if (!delivery) return;
  if (delivery.status === "delivered" || delivery.status === "cancelled") return; // idempotent re-run / tombstoned
  const [destination] = await db.select().from(destinations).where(eq(destinations.id, delivery.destinationId)).limit(1);
  if (!destination || !destination.enabled) {
    await db.update(deliveries).set({ status: "failed", lastError: DESTINATION_DISABLED, updatedAt: new Date() }).where(eq(deliveries.id, deliveryId));
    return;
  }

  let ctx: DeliveryContext | RecipientDeliveryContext;
  if (delivery.responseId !== null) {
    const [response] = await db.select().from(responses).where(eq(responses.id, delivery.responseId)).limit(1);
    if (!response || (response.deletedAt !== null && delivery.event !== "response.deleted")) {
      // §10: the tombstone removes the response from every destination's view —
      // terminally skip (no attempt, no rethrow) instead of calling the
      // destination. `response.deleted` deliveries are exempt: the erasure
      // signal only ever exists FOR a tombstoned response.
      await db.update(deliveries).set({ status: "cancelled", lastError: "response deleted", updatedAt: new Date() }).where(eq(deliveries.id, deliveryId));
      return;
    }
    const [form] = await db.select().from(forms).where(eq(forms.id, destination.formId)).limit(1);
    const [version] = await db.select().from(formVersions).where(eq(formVersions.id, response.versionId)).limit(1);
    const rows = await db.select().from(answersTable).where(eq(answersTable.responseId, response.id));
    ctx = { delivery, destination, form, definition: version.definition, version: { id: version.id, number: version.number }, response, answers: rows.map((r) => ({ fieldId: r.fieldId, fieldKey: r.fieldKey, value: r.value, text: r.text })) };
  } else {
    const [recipient] = await db.select().from(recipients).where(eq(recipients.id, String(delivery.recipientId))).limit(1);
    if (!recipient) return; // hard-deleted under the queued job — the FK cascade erases the delivery too; quiet, like delivery-not-found
    const [form] = await db.select().from(forms).where(eq(forms.id, destination.formId)).limit(1);
    ctx = { delivery, destination, form, recipient };
  }

  const started = Date.now();
  try {
    let result: { statusCode: number };
    let detail: AttemptDetail | undefined;
    const config = destination.config;
    if (config.type === "webhook") {
      const wh = await deliverWebhook(ctx, config);
      detail = wh.detail;
      if (wh.outcome === "gone") {
        // 410: deliverWebhook already disabled the destination — record the
        // attempt, fail the delivery terminally, and let the job complete
        // (no retry can succeed against a receiver that said gone).
        await db.transaction(async (tx) => {
          await tx.insert(deliveryAttempts).values({ id: newId("att"), deliveryId, statusCode: 410, durationMs: Date.now() - started, requestHeaders: wh.detail.requestHeaders, responseHeaders: wh.detail.responseHeaders, responseBody: wh.detail.responseBody });
          await tx.update(deliveries).set({ status: "failed", attempts: delivery.attempts + 1, lastStatusCode: 410, lastError: RECEIVER_GONE, updatedAt: new Date() }).where(eq(deliveries.id, deliveryId));
          await auditDelivery(tx, "delivery.failed", delivery, destination, "receiver_gone");
        });
        await notifyDeliveryFailed(destination, delivery);
        return;
      }
      result = { statusCode: wh.detail.statusCode ?? 200 }; // delivered always carries the 2xx status
    } else if ("response" in ctx) {
      switch (config.type) {
        case "email_notify": {
          const en = await deliverEmailNotify(ctx, config);
          if (en.outcome === "mail_off") return await recordMailOff(delivery, destination, started);
          result = { statusCode: en.statusCode };
          break;
        }
        case "auto_reply": {
          const ar = await deliverAutoReply(ctx, config);
          if (ar.outcome === "mail_off") return await recordMailOff(delivery, destination, started);
          if (ar.outcome === "skipped") {
            // Ruling 16: no usable address / per-address hourly cap are
            // TERMINAL — record the attempt, fail the delivery, and let the
            // job complete (no retry could change either). email_limited
            // THROWS out of deliverAutoReply instead and rides the normal
            // failure path below (retry on backoff).
            await db.transaction(async (tx) => {
              await tx.insert(deliveryAttempts).values({ id: newId("att"), deliveryId, durationMs: Date.now() - started, error: ar.reason });
              await tx.update(deliveries).set({ status: "failed", attempts: delivery.attempts + 1, lastError: ar.reason, updatedAt: new Date() }).where(eq(deliveries.id, deliveryId));
              await auditDelivery(tx, "delivery.failed", delivery, destination, ar.reason);
            });
            return;
          }
          result = { statusCode: ar.statusCode };
          break;
        }
        case "fennec": {
          // Fennec folds a deletion note onto an open lead and creates a lead
          // when there is none. A response that never reached Fennec has
          // nothing there to annotate, so the note must not go: a lead made
          // of an erasure notice is the opposite of erasing.
          if (delivery.event === "response.deleted" && !(await reachedFennec(delivery.responseId as string, destination.formId))) {
            return await recordCancelled(delivery, destination, started, FENNEC_NOTHING_TO_ANNOTATE, FENNEC_NOTHING_TO_ANNOTATE);
          }
          let fx;
          try {
            fx = await deliverFennec(ctx, config);
          } catch (err) {
            if (err instanceof FennecNoEmail) {
              // Ruling 11: no usable respondent email is TERMINAL — record
              // the attempt, fail the delivery, and let the job complete
              // (no retry can conjure an address).
              await db.transaction(async (tx) => {
                await tx.insert(deliveryAttempts).values({ id: newId("att"), deliveryId, durationMs: Date.now() - started, error: "fennec_no_email" });
                await tx.update(deliveries).set({ status: "failed", attempts: delivery.attempts + 1, lastError: "fennec_no_email", updatedAt: new Date() }).where(eq(deliveries.id, deliveryId));
                await auditDelivery(tx, "delivery.failed", delivery, destination, "fennec_no_email");
              });
              return;
            }
            throw err;
          }
          // deliverFennec never says "gone" (no 410-disable — the pairing is
          // instance-level), so the outcome maps like a delivered webhook.
          detail = fx.detail;
          result = { statusCode: fx.detail.statusCode ?? 200 };
          break;
        }
        default:
          // Exhaustive over DestinationConfig — reachable only via a malformed row.
          throw new Error(`unknown destination type ${(config as DestinationConfig).type}`);
      }
    } else {
      // enqueueRecipientDeliveries fans recipient events out to webhooks ONLY.
      throw new Error("recipient event for non-webhook destination: enqueue filter bug");
    }
    await db.transaction(async (tx) => {
      await tx.insert(deliveryAttempts).values({ id: newId("att"), deliveryId, statusCode: result.statusCode, durationMs: Date.now() - started, requestHeaders: detail?.requestHeaders, responseHeaders: detail?.responseHeaders, responseBody: detail?.responseBody });
      await tx.update(deliveries).set({ status: "delivered", attempts: delivery.attempts + 1, lastStatusCode: result.statusCode, lastError: null, updatedAt: new Date() }).where(eq(deliveries.id, deliveryId));
      await tx.update(destinations).set({ consecutiveFailures: 0 }).where(eq(destinations.id, destination.id));
      await auditDelivery(tx, "delivery.sent", delivery, destination);
    });
  } catch (err) {
    const message = (err as Error).message.slice(0, 1000);
    const detail = err instanceof DeliveryHttpError ? err.detail : undefined;
    await db.transaction(async (tx) => {
      await tx.insert(deliveryAttempts).values({ id: newId("att"), deliveryId, statusCode: detail?.statusCode, durationMs: Date.now() - started, requestHeaders: detail?.requestHeaders, responseHeaders: detail?.responseHeaders, responseBody: detail?.responseBody, error: message });
      await tx.update(deliveries).set({ status: opts.finalAttempt ? "dead" : "failed", attempts: delivery.attempts + 1, lastStatusCode: detail?.statusCode, lastError: message, updatedAt: new Date() }).where(eq(deliveries.id, deliveryId));
      await tx.update(destinations).set({ consecutiveFailures: sql`${destinations.consecutiveFailures} + 1` }).where(eq(destinations.id, destination.id));
      // Ruling 6: the last attempt marks the delivery dead HERE, in the same
      // TX, with exactly one operator-visible audit (the owner digest's feed).
      if (opts.finalAttempt) {
        await writeAudit(tx, { actor: { type: "system" }, action: "delivery.dead", targetType: "delivery", targetId: deliveryId, meta: { destinationId: destination.id, event: delivery.event } });
      }
    });
    if (opts.finalAttempt) await notifyDeliveryFailed(destination, delivery);
    throw err; // Corsac's failJob schedules the retry — and deads the job alongside a finalAttempt delivery
  }
}

/**
 * The reaper deaded a `delivery.run` job whose worker died during its final
 * attempt, so runDelivery's final-failure branch never ran. Settle the
 * delivery as that branch does: `dead`, one `delivery.dead` audit, the bell.
 * A delivery that already settled (delivered, cancelled, dead) or is gone is
 * left alone.
 */
export async function settleReapedDelivery(deliveryId: string): Promise<void> {
  const [delivery] = await db.select().from(deliveries).where(eq(deliveries.id, deliveryId)).limit(1);
  if (!delivery || !["pending", "failed"].includes(delivery.status)) return;
  const [destination] = await db.select().from(destinations).where(eq(destinations.id, delivery.destinationId)).limit(1);
  if (!destination) return;
  const settled = await db.transaction(async (tx) => {
    const rows = await tx
      .update(deliveries)
      .set({ status: "dead", lastError: "worker stopped during the final attempt", updatedAt: new Date() })
      .where(and(eq(deliveries.id, deliveryId), inArray(deliveries.status, ["pending", "failed"])))
      .returning({ id: deliveries.id });
    if (rows.length === 0) return false;
    await writeAudit(tx, { actor: { type: "system" }, action: "delivery.dead", targetType: "delivery", targetId: deliveryId, meta: { destinationId: destination.id, event: delivery.event } });
    return true;
  });
  if (settled) await notifyDeliveryFailed(destination, delivery);
}

/** A deletion note for a response no Fennec destination of the form ever delivered: there is no lead to note. */
const FENNEC_NOTHING_TO_ANNOTATE = "fennec_nothing_to_annotate";

/** Whether any Fennec destination of the form delivered this response's submission (the pairing is one per instance). */
async function reachedFennec(responseId: string, formId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: deliveries.id })
    .from(deliveries)
    .innerJoin(destinations, eq(deliveries.destinationId, destinations.id))
    .where(and(
      eq(deliveries.responseId, responseId),
      eq(deliveries.event, "response.submitted"),
      eq(deliveries.status, "delivered"),
      eq(destinations.formId, formId),
      eq(destinations.type, "fennec"),
    ))
    .limit(1);
  return row !== undefined;
}

/**
 * An email destination on a server with no mail service: nothing went out. The attempt says why
 * (MAIL_OFF, which the delivery log shows) and the delivery is cancelled, not failed: nothing failed and
 * no retry could send it. Once mail is set up, Replay sends it.
 */
function recordMailOff(
  delivery: typeof deliveries.$inferSelect,
  destination: typeof destinations.$inferSelect,
  started: number,
): Promise<void> {
  return recordCancelled(delivery, destination, started, MAIL_OFF, "mail_off");
}

/** Settle a delivery nothing was sent for: the attempt carries `error` (the delivery log shows it), the audit `reason`. */
async function recordCancelled(
  delivery: typeof deliveries.$inferSelect,
  destination: typeof destinations.$inferSelect,
  started: number,
  error: string,
  reason: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.insert(deliveryAttempts).values({ id: newId("att"), deliveryId: delivery.id, durationMs: Date.now() - started, error });
    await tx.update(deliveries).set({ status: "cancelled", attempts: delivery.attempts + 1, lastError: error, updatedAt: new Date() }).where(eq(deliveries.id, delivery.id));
    await auditDelivery(tx, "delivery.failed", delivery, destination, reason);
  });
}

/**
 * Activity for a delivery that settled: sent, or failed for good (a retryable failure is not news until
 * `delivery.dead`). Ids, the event and a reason code only, never a body: the receiver's answer stays in
 * `delivery_attempts`, where the delivery log shows it.
 */
function auditDelivery(
  tx: DbOrTx,
  action: "delivery.sent" | "delivery.failed",
  delivery: typeof deliveries.$inferSelect,
  destination: typeof destinations.$inferSelect,
  reason?: string,
): Promise<void> {
  return writeAudit(tx, {
    actor: { type: "system" },
    action,
    targetType: "delivery",
    targetId: delivery.id,
    meta: { destinationId: destination.id, event: delivery.event, ...(reason ? { reason } : {}) },
  });
}

/** The bell: a delivery that gave up (dead, or a receiver that said gone) is the form's people's to hear about. */
function notifyDeliveryFailed(destination: typeof destinations.$inferSelect, delivery: typeof deliveries.$inferSelect): Promise<void> {
  return notifyForm(db, { event: "delivery.failed", formId: destination.formId, responseId: delivery.responseId, detail: destination.type });
}
