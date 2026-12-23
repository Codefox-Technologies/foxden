import { and, desc, eq } from "drizzle-orm";
import type { FormDefinition } from "@codefoxai/pampas-core";
import { type Actor, writeAudit } from "@/lib/audit/write";
import { db } from "@/lib/db/client";
import { answers, deliveries, destinations, responses } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { runDelivery } from "./deliver";
import { TEST_MODE_HELD } from "./enqueue";
import { leadContact } from "./fennec";
import { defaultFennecMapping } from "./fennec-fields";
import { getPairing } from "./pairing";
import { fennecDestination, setFennecLeads } from "./service";
import { deliveryReason, isRetrying } from "./words";

/** Where a form stands with leads, for the screens that offer it. */
export type LeadsState =
  /** Not connected to Fennec, or the form asks for no email and no phone number: nothing to offer. */
  | "none"
  /** It could, and nobody has said yet: the screens ask. */
  | "offer"
  /** A person makes each lead. */
  | "asked"
  /** Each new response becomes one by itself. */
  | "every";

export async function leadsState(formId: string, definition: FormDefinition): Promise<LeadsState> {
  if (!(await getPairing("fennec"))) return "none";
  const existing = await fennecDestination(formId);
  if (existing) return existing.destination.enabled && !existing.config.onlyWhenAsked ? "every" : "asked";
  const mapping = defaultFennecMapping(definition.fields);
  return mapping.email || mapping.phone ? "offer" : "none";
}

/** Why a response cannot be made a lead now, as a code `words.ts` knows, or null when it can. */
export function leadRefusal(response: Pick<typeof responses.$inferSelect, "deletedAt" | "suspectedSpam" | "testMode"> & { status: string }): string | null {
  if (response.deletedAt || !["submitted", "edited"].includes(response.status)) return "lead_not_submitted";
  if (response.suspectedSpam) return "lead_held";
  return response.testMode ? TEST_MODE_HELD : null;
}

/** Whether the response page offers Make a lead: Fennec is connected and this person left an email or a phone number. */
export async function canMakeLead(
  formId: string,
  definition: FormDefinition,
  response: Parameters<typeof leadRefusal>[0] & { verifiedEmail: string | null },
  given: ReadonlyArray<{ fieldKey: string; text: string | null }>,
): Promise<boolean> {
  if (leadRefusal(response) || !(await getPairing("fennec"))) return false;
  const mapping = (await fennecDestination(formId))?.config.mapping ?? defaultFennecMapping(definition.fields);
  return leadContact(mapping, given.map((a) => ({ ...a, value: null })), response.verifiedEmail) !== null;
}

/**
 * One whose delivery is still being retried has that delivery tried again, never a second one made; the row lock
 * keeps two people pressing at once to one.
 */
export async function makeLead(actor: Actor, formId: string, responseId: string): Promise<{ ok: true; already: boolean } | { error: string; reason?: string }> {
  const ready = await setFennecLeads(actor, formId, "asked");
  if ("error" in ready) return ready;
  const target = await fennecDestination(formId);
  if (!target) return { error: "not_found" };

  const claimed = await db.transaction(async (tx): Promise<{ deliveryId: string } | { already: true } | { error: string }> => {
    const [response] = await tx.select().from(responses).where(and(eq(responses.id, responseId), eq(responses.formId, formId))).limit(1).for("update");
    if (!response) return { error: "lead_not_submitted" };
    const refused = leadRefusal(response);
    if (refused) return { error: refused };
    const given = await tx.select().from(answers).where(eq(answers.responseId, responseId));
    if (!leadContact(target.config.mapping, given, response.verifiedEmail)) return { error: "lead_no_contact" };

    const sent = await tx
      .select({ id: deliveries.id, status: deliveries.status, lastError: deliveries.lastError, replayOf: deliveries.replayOf })
      .from(deliveries)
      .innerJoin(destinations, eq(deliveries.destinationId, destinations.id))
      .where(and(eq(deliveries.responseId, responseId), eq(deliveries.event, "response.submitted"), eq(destinations.formId, formId), eq(destinations.type, "fennec")))
      .orderBy(desc(deliveries.createdAt), desc(deliveries.id));
    if (sent.some((d) => d.status === "delivered")) return { already: true };
    const open = sent.find((d) => d.status === "pending" || isRetrying(d));
    if (open) return { deliveryId: open.id };

    const id = newId("dlv");
    const last = sent[0];
    await tx.insert(deliveries).values({ id, destinationId: target.destination.id, event: "response.submitted", responseId, replayOf: last ? (last.replayOf ?? last.id) : null });
    // The queue is the second try: the first is made below, so the person who pressed hears how it went.
    await enqueueJob(tx, "delivery.run", { deliveryId: id }, { idempotencyKey: `delivery:${id}`, maxAttempts: 8, runAt: new Date(Date.now() + 60_000) });
    await writeAudit(tx, { actor, action: "response.make_lead", targetType: "response", targetId: responseId, meta: { formId } });
    return { deliveryId: id };
  });
  if ("error" in claimed) return claimed;
  if ("already" in claimed) return { ok: true, already: true };

  // A failed try is recorded on the delivery, which is what is read back.
  await runDelivery(claimed.deliveryId).catch(() => {});
  const [after] = await db
    .select({ status: deliveries.status, lastError: deliveries.lastError, lastStatusCode: deliveries.lastStatusCode })
    .from(deliveries)
    .where(eq(deliveries.id, claimed.deliveryId))
    .limit(1);
  if (after?.status === "delivered") return { ok: true, already: false };
  return { error: "lead_not_delivered", reason: (after && deliveryReason({ ...after, destinationType: "fennec" })) ?? undefined };
}
