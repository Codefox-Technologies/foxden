import { and, eq, or, sql } from "drizzle-orm";
import type { CapeDoNotCallRequest, CapeDoNotCallResponse } from "@codefox/shared/contracts/contact-lookup.ts";
import { newId } from "@/common/ids";
import { normalizePhone } from "@/common/normalize";
import type { Db, DbOrTx } from "@/db/client";
import { contacts, doNotCallNumbers, webhookDeliveries } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { refuseForClient } from "@/modules/calls/blocked-numbers";

/** The delivery row's source, shared with the leads' (`./lead.ts`). */
const CAPE_SOURCE = "cape";

/**
 * The number is refused for every dial Fennec offers, and each person whose own mobile or direct line it
 * is gets the Do Not Call flag, archived people included. Somebody who only shares it as their switchboard
 * is not marked. A refusal for one client of Cape's (`client`) marks nobody: Cape's other clients may
 * still call. Once per refusal, under a lock on its key: the first is kept as a `webhook_deliveries` row,
 * so a repeat changes nothing, also after somebody here allowed calls again.
 */
export async function refusalFromCape(db: Db, input: CapeDoNotCallRequest): Promise<CapeDoNotCallResponse> {
  return db.transaction(async (tx) => {
    const key = `cape:do_not_call:${input.refusalId}`;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
    const [done] = await tx
      .select({ id: webhookDeliveries.id })
      .from(webhookDeliveries)
      .where(and(eq(webhookDeliveries.source, CAPE_SOURCE), eq(webhookDeliveries.idempotencyKey, key)))
      .limit(1);
    if (done) return { marked: 0 };

    const why = { by: CAPE_SOURCE, source: input.source, reason: input.reason, refusalId: input.refusalId };
    if (!input.client) await blockForEverybody(tx, input, why);
    else await refuseForClient(tx, { refusalId: input.refusalId, client: input.client, about: { e164: input.e164 }, why });

    // The digits only narrow the scan: a line is this number when it normalises to it.
    const sig = input.e164.replace(/\D/g, "").slice(-8);
    const digits = (col: typeof contacts.phone | typeof contacts.directPhone) => sql`regexp_replace(coalesce(${col}, ''), '[^0-9]', '', 'g') LIKE ${"%" + sig}`;
    const holders = await tx
      .select({ id: contacts.id, normalizedPhone: contacts.normalizedPhone, phone: contacts.phone, directPhone: contacts.directPhone })
      .from(contacts)
      .where(and(input.client ? undefined : eq(contacts.doNotCall, false), or(eq(contacts.normalizedPhone, input.e164), digits(contacts.phone), digits(contacts.directPhone))));
    const people = holders.filter((c) => c.normalizedPhone === input.e164 || [c.phone, c.directPhone].some((n) => normalizePhone(n) === input.e164));
    for (const { id } of people) {
      if (input.client) await refuseForClient(tx, { refusalId: input.refusalId, client: input.client, about: { contactId: id }, why });
      else await markDoNotCall(tx, id, why);
    }
    const marked = input.client ? 0 : people.length;

    await tx.insert(webhookDeliveries).values({
      id: newId("whd"), source: CAPE_SOURCE, idempotencyKey: key, status: "processed", processedAt: new Date(),
      payload: { type: "do_not_call", refusalId: input.refusalId, marked },
    });
    return { marked };
  });
}

async function blockForEverybody(tx: DbOrTx, input: CapeDoNotCallRequest, why: Record<string, unknown>): Promise<void> {
  const block = { source: CAPE_SOURCE, sourceRef: input.refusalId, reason: input.reason, blockedAt: new Date(), liftedAt: null, liftedBy: null };
  await tx
    .insert(doNotCallNumbers)
    .values({ e164: input.e164, ...block })
    .onConflictDoUpdate({ target: doNotCallNumbers.e164, set: block });
  await writeAudit(tx, { actorUserId: null, action: "phone_number.do_not_call", entityType: "phone_number", entityId: input.refusalId, after: { e164: input.e164, ...why } });
}

export async function markDoNotCall(tx: DbOrTx, contactId: string, why: Record<string, unknown>): Promise<void> {
  const [marked] = await tx
    .update(contacts)
    .set({ doNotCall: true, updatedAt: new Date() })
    .where(and(eq(contacts.id, contactId), eq(contacts.doNotCall, false)))
    .returning({ id: contacts.id });
  if (marked) await writeAudit(tx, { actorUserId: null, action: "contact.do_not_call", entityType: "contact", entityId: contactId, before: { doNotCall: false }, after: { doNotCall: true, ...why } });
}
