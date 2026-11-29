import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { deliveries, deliveryAttempts, destinations, forms, responses, type DestinationConfig } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { formHasCaptcha } from "@/lib/anti-spam/captcha";
import { DAY_MS } from "@/lib/retention/sweep";

export type ResponseEvent = "response.submitted" | "response.edited" | "response.deleted";
export type RecipientEvent = "recipient.opened" | "recipient.started";

/** §8's per-type event filter. `captchaOn`/`verified` gate auto_reply only. */
function wantsEvent(config: DestinationConfig, event: ResponseEvent, captchaOn: boolean, verified: boolean | undefined): boolean {
  switch (config.type) {
    case "email_notify":
      return event === "response.submitted";
    case "auto_reply":
      // §8: unavailable on forms without an EFFECTIVE captcha (formHasCaptcha)
      // unless the response is OTP-verified.
      return event === "response.submitted" && (captchaOn || verified === true);
    case "webhook":
      return config.events.includes(event);
    case "fennec":
      // Ruling 12: the deleted event posts Fennec's deletion note.
      return event === "response.submitted" || event === "response.deleted";
    default:
      return false;
  }
}

type DestRow = typeof destinations.$inferSelect;

/**
 * Why an auto-reply was held back by §8's gate (no effective captcha, response
 * not OTP-verified). Recorded on a cancelled delivery so the operator sees it
 * in the delivery log; replayDelivery refuses it, since a replay would send
 * exactly the mail the gate exists to stop.
 */
export const AUTO_REPLY_UNAVAILABLE = "auto_reply_unavailable";

/**
 * Why a test-mode answer did not go to a destination that reaches past the
 * form's owner: a Fennec lead lands in the company's CRM and an auto-reply
 * mails the respondent, so a test would make real records and real mail.
 * Email notifications and webhooks still go, marked as tests, so the owner
 * can try them. Recorded on a cancelled delivery; never replayed.
 */
export const TEST_MODE_HELD = "test_mode";

/** Destination types a test-mode answer never reaches (see TEST_MODE_HELD). */
const HELD_IN_TEST_MODE = new Set<DestinationConfig["type"]>(["fennec", "auto_reply"]);

async function recordHeld(tx: DbOrTx, destinationId: string, event: ResponseEvent, responseId: string, reason: string): Promise<void> {
  const deliveryId = newId("dlv");
  await tx.insert(deliveries).values({ id: deliveryId, destinationId, event, responseId, status: "cancelled", attempts: 1, lastError: reason });
  await tx.insert(deliveryAttempts).values({ id: newId("att"), deliveryId, error: reason });
}

/** Ruling 7: a destination 20+ consecutive failures deep backs off to one try a day. */
async function enqueueRunJob(tx: DbOrTx, deliveryId: string, dest: DestRow): Promise<void> {
  await enqueueJob(tx, "delivery.run", { deliveryId }, {
    idempotencyKey: `delivery:${deliveryId}`,
    maxAttempts: 8,
    runAt: dest.consecutiveFailures >= 20 ? new Date(Date.now() + DAY_MS) : undefined,
  });
}

/**
 * Insert a `deliveries` row + `delivery.run` outbox job for every enabled
 * destination of the form that wants `event` — in the SAME transaction as
 * the domain write, so a crash can never lose or double-run a delivery.
 * Returns how many deliveries were queued (an auto-reply the §8 gate held
 * back, or a test-mode answer kept from Fennec and auto-replies, gets a
 * cancelled row, not counted). Digest-frequency email_notify
 * destinations get the delivery WITHOUT a job (ruling 8 — the digest sweep
 * folds open deliveries). Callers withhold this entirely for spam-flagged
 * responses (spec §8/§9: excluded from destinations until accepted).
 */
export async function enqueueResponseDeliveries(
  tx: DbOrTx,
  formId: string,
  responseId: string,
  event: ResponseEvent = "response.submitted",
  opts: { verified?: boolean } = {},
): Promise<number> {
  const [form] = await tx.select({ settings: forms.settings }).from(forms).where(eq(forms.id, formId)).limit(1);
  const captchaOn = await formHasCaptcha(form?.settings);
  const [response] = await tx.select({ testMode: responses.testMode }).from(responses).where(eq(responses.id, responseId)).limit(1);
  const testMode = response?.testMode === true;
  const dests = await tx.select().from(destinations).where(and(eq(destinations.formId, formId), eq(destinations.enabled, true)));
  let created = 0;
  for (const dest of dests) {
    if (testMode && HELD_IN_TEST_MODE.has(dest.config.type)) {
      // Only an event the destination would have taken leaves a row, so the log says why nothing went.
      if (wantsEvent(dest.config, event, true, true)) await recordHeld(tx, dest.id, event, responseId, TEST_MODE_HELD);
      continue;
    }
    if (!wantsEvent(dest.config, event, captchaOn, opts.verified)) {
      // The gate held this one back: no job, but a row that says why.
      if (dest.config.type === "auto_reply" && event === "response.submitted") await recordHeld(tx, dest.id, event, responseId, AUTO_REPLY_UNAVAILABLE);
      continue;
    }
    created += 1;
    const deliveryId = newId("dlv");
    await tx.insert(deliveries).values({ id: deliveryId, destinationId: dest.id, event, responseId });
    if (dest.type === "email_notify" && dest.frequency !== "immediate") continue; // ruling 8: the digest sweep runs these
    await enqueueRunJob(tx, deliveryId, dest);
  }
  return created;
}

/**
 * Recipient-subject fan-out (§8): webhook destinations subscribed to the
 * event, delivery rows carrying `recipientId` (the CHECK's other arm).
 * Same transactional and backoff rules as the response fan-out.
 */
export async function enqueueRecipientDeliveries(
  tx: DbOrTx,
  formId: string,
  recipientId: string,
  event: RecipientEvent,
): Promise<number> {
  const dests = await tx.select().from(destinations).where(and(eq(destinations.formId, formId), eq(destinations.enabled, true)));
  let created = 0;
  for (const dest of dests) {
    if (dest.config.type !== "webhook" || !dest.config.events.includes(event)) continue;
    created += 1;
    const deliveryId = newId("dlv");
    await tx.insert(deliveries).values({ id: deliveryId, destinationId: dest.id, event, recipientId });
    await enqueueRunJob(tx, deliveryId, dest);
  }
  return created;
}
