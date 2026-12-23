import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { deliveries, deliveryAttempts, destinations, forms, responses, type DestinationConfig } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { formHasCaptcha } from "@/lib/anti-spam/captcha";
import { DAY_MS } from "@/lib/retention/sweep";

type ResponseEvent = "response.submitted" | "response.edited" | "response.deleted";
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
      // Ruling 12: the deleted event posts Fennec's deletion note, for a lead a person asked for too.
      return (event === "response.submitted" && !config.onlyWhenAsked) || event === "response.deleted";
    case "growth":
      // A sign-up is made once, from the response as submitted; an erasure is Growth's own, by the person.
      return event === "response.submitted";
    case "growth_survey":
      // An answer to a longer Growth survey, once, from the response as submitted.
      return event === "response.submitted";
    case "sechura":
      // The record is made once, from the response as submitted. An edit or a deletion afterwards is a note on it.
      return true;
    default:
      return false;
  }
}

type DestRow = typeof destinations.$inferSelect;

/** replayDelivery refuses it, since a replay would send exactly the mail the gate exists to stop. */
export const AUTO_REPLY_UNAVAILABLE = "auto_reply_unavailable";

/**
 * A test-mode answer must not go to Fennec or an auto-reply: it would make real records and real
 * mail. Never replayed.
 */
export const TEST_MODE_HELD = "test_mode";

/** Destination types a test-mode answer never reaches (see TEST_MODE_HELD). */
const HELD_IN_TEST_MODE = new Set<DestinationConfig["type"]>([
  "fennec",
  "auto_reply",
  "growth",
  "sechura",
]);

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
 * In the same transaction as the domain write, so a crash can never lose or double-run a delivery. Digest
 * destinations get the delivery without a job: the digest sweep folds them.
 * Callers must not call this for a spam-flagged response until it is accepted.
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
