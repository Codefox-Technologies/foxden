import { and, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { RefusedClient } from "@codefox/shared/contracts/events.ts";
import { newId } from "@/common/ids";
import { normalizePhone } from "@/common/normalize";
import type { DbOrTx } from "@/db/client";
import { clientRefusals, contacts, doNotCallNumbers, providerCallFlags } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";

/**
 * Beside the person's own Do Not Call. A refusal on a switchboard refuses the number for everybody on it,
 * without marking the people, whose own mobiles stay callable. Every dial must ask: the buttons
 * (`dialState`, `callableNumbers`) and the server when a call is placed (`startCall`). A no to one of
 * Cape's clients is that client's alone (`client_refusals`, `refusedClientIds`) and is never in these
 * lists: Fennec's own line may still ring them. A data provider's flag (`provider_call_flags`) refuses its
 * number until somebody who can manage Fennec allows it.
 */

const e164s = (numbers: Array<string | null | undefined>) => [...new Set(numbers.flatMap((n) => normalizePhone(n) ?? []))];

/** As E.164. Any format goes in. */
export async function blockedNumbers(db: DbOrTx, numbers: Array<string | null | undefined>): Promise<Set<string>> {
  const asked = e164s(numbers);
  if (!asked.length) return new Set();
  const rows = await db
    .select({ e164: doNotCallNumbers.e164 })
    .from(doNotCallNumbers)
    .where(and(inArray(doNotCallNumbers.e164, asked), isNull(doNotCallNumbers.liftedAt)))
    .union(db.select({ e164: providerCallFlags.number }).from(providerCallFlags).where(and(inArray(providerCallFlags.number, asked), isNull(providerCallFlags.allowedAt))));
  return new Set(rows.map((r) => r.e164));
}

/** On the person when the provider named no number. */
const flagKey = (number: string | null | undefined, contactId: string) => normalizePhone(number) ?? `contact:${contactId}`;

/** The provider whose flag a manager has to allow before these may be called; null when there is none. */
export async function flaggedBy(db: DbOrTx, numbers: Array<string | null | undefined>, contactId: string): Promise<string | null> {
  const asked = e164s(numbers);
  const [flag] = await db
    .select({ provider: providerCallFlags.provider })
    .from(providerCallFlags)
    .where(and(isNull(providerCallFlags.allowedAt), or(eq(providerCallFlags.contactId, contactId), asked.length ? inArray(providerCallFlags.number, asked) : undefined)))
    .limit(1);
  return flag?.provider ?? null;
}

/** Once allowed, the flag marks nobody again. */
export async function flagAllowed(db: DbOrTx, number: string | null | undefined, contactId = ""): Promise<boolean> {
  const rows = await db
    .select({ number: providerCallFlags.number })
    .from(providerCallFlags)
    .where(and(eq(providerCallFlags.number, flagKey(number, contactId)), isNotNull(providerCallFlags.allowedAt)));
  return rows.length > 0;
}

/** Kept whether or not the person was marked already. One a manager allowed stays allowed. */
export async function keepFlag(tx: DbOrTx, input: { provider: string; number: string | null | undefined; contactId: string; actorUserId: string }): Promise<void> {
  const { provider, contactId, actorUserId } = input;
  const number = flagKey(input.number, contactId);
  const [added] = await tx.insert(providerCallFlags).values({ number, provider, contactId }).onConflictDoNothing().returning({ number: providerCallFlags.number });
  if (added) await writeAudit(tx, { actorUserId, action: "contact.flagged_by_provider", entityType: "contact", entityId: contactId, after: { provider, number } });
  // A record made again after the first was deleted is the one the flag is about now.
  else await tx.update(providerCallFlags).set({ contactId }).where(and(eq(providerCallFlags.number, number), isNull(providerCallFlags.allowedAt)));
}

type Lines = { id: string; phone: string | null; directPhone?: string | null; hqPhone?: string | null };
/** By client name. */
type RefusedFor = { person: string[]; switchboard: string[] };

/** A person not in the map refused none. */
export async function refusedForClients(db: DbOrTx, people: Lines[]): Promise<Map<string, RefusedFor>> {
  const out = new Map<string, RefusedFor>();
  if (!people.length) return out;
  const numbers = e164s(people.flatMap((p) => [p.phone, p.directPhone, p.hqPhone]));
  const rows = await db
    .select({ e164: clientRefusals.e164, contactId: clientRefusals.contactId, name: clientRefusals.clientName })
    .from(clientRefusals)
    .where(and(isNull(clientRefusals.liftedAt), or(inArray(clientRefusals.contactId, people.map((p) => p.id)), numbers.length ? inArray(clientRefusals.e164, numbers) : undefined)));
  if (!rows.length) return out;
  for (const p of people) {
    const own = e164s([p.phone, p.directPhone]);
    const hq = normalizePhone(p.hqPhone);
    const names = (of: (r: (typeof rows)[number]) => boolean) => [...new Set(rows.filter(of).map((r) => r.name))].sort();
    const person = names((r) => r.contactId === p.id || (r.e164 !== null && own.includes(r.e164)));
    const switchboard = names((r) => r.e164 !== null && r.e164 === hq);
    if (person.length || switchboard.length) out.set(p.id, { person, switchboard });
  }
  return out;
}

/** Each number as E.164, or null when it is not to be called. */
export interface DialState {
  /**
   * The person is marked, or a line of their own is refused: "Allow calls again" undoes both
   * (`updateContact`).
   */
  doNotCall: boolean;
  /** The data provider whose flag stops calls until a manager allows them, or null. */
  flaggedBy: string | null;
  switchboardRefused: boolean;
  /** By client name; everybody else may still call them. */
  refusedFor: RefusedFor;
  /** Both of those, for the badge. */
  notFor: string[];
  phone: string | null;
  directPhone: string | null;
  hqPhone: string | null;
}

export async function dialState(
  db: DbOrTx,
  contact: { id: string; phone: string | null; directPhone: string | null; hqPhone: string | null; doNotCall: boolean },
): Promise<DialState> {
  const blocked = await blockedNumbers(db, [contact.phone, contact.directPhone, contact.hqPhone]);
  const refusedFor = (await refusedForClients(db, [contact])).get(contact.id) ?? { person: [], switchboard: [] };
  const refused = (value: string | null) => blocked.has(normalizePhone(value) ?? "");
  const doNotCall = contact.doNotCall || refused(contact.phone) || refused(contact.directPhone);
  const dial = (value: string | null) => (doNotCall || refused(value) ? null : normalizePhone(value));
  return {
    doNotCall,
    flaggedBy: doNotCall ? await flaggedBy(db, [contact.phone, contact.directPhone], contact.id) : null,
    switchboardRefused: refused(contact.hqPhone),
    refusedFor,
    notFor: [...new Set([...refusedFor.person, ...refusedFor.switchboard])],
    phone: dial(contact.phone),
    directPhone: dial(contact.directPhone),
    hqPhone: dial(contact.hqPhone),
  };
}

/** The number was refused for these clients, or somebody whose number it is was. */
export async function refusedClientIds(db: DbOrTx, e164: string): Promise<string[]> {
  // The digits only narrow the read: a line is this number when it normalises to it.
  const ends = (col: AnyPgColumn) => sql`regexp_replace(coalesce(${col}, ''), '[^0-9]', '', 'g') LIKE ${"%" + e164.replace(/\D/g, "").slice(-8)}`;
  const rows = await db
    .select({ clientId: clientRefusals.clientId, e164: clientRefusals.e164, phone: contacts.phone, directPhone: contacts.directPhone, hqPhone: contacts.hqPhone })
    .from(clientRefusals)
    .leftJoin(contacts, eq(contacts.id, clientRefusals.contactId))
    .where(and(isNull(clientRefusals.liftedAt), or(eq(clientRefusals.e164, e164), ends(contacts.phone), ends(contacts.directPhone), ends(contacts.hqPhone))));
  return [...new Set(rows.filter((r) => r.e164 === e164 || e164s([r.phone, r.directPhone, r.hqPhone]).includes(e164)).map((r) => r.clientId))];
}

/** The same refusal about the same one is kept once, also after it was lifted. */
export async function refuseForClient(tx: DbOrTx, input: { refusalId: string; client: RefusedClient; about: { e164: string } | { contactId: string }; why: Record<string, unknown> }): Promise<void> {
  const [row] = await tx
    .insert(clientRefusals)
    .values({ id: newId("crf"), refusalId: input.refusalId, clientId: input.client.id, clientName: input.client.name, ...input.about })
    .onConflictDoNothing()
    .returning({ id: clientRefusals.id });
  if (!row) return;
  const subject = "contactId" in input.about ? { entityType: "contact", entityId: input.about.contactId } : { entityType: "phone_number", entityId: input.refusalId };
  await writeAudit(tx, { actorUserId: null, action: `${subject.entityType}.refused_for_client`, ...subject, after: { client: input.client, ...input.about, ...input.why } });
}

/**
 * For everybody and for each client. The caller must first ask whether they may lift a provider's flag
 * (`allowCalls`, `modules/contacts/service.ts`). The row stays, with who and when; a new refusal blocks it
 * again.
 */
export async function allowNumbers(tx: DbOrTx, numbers: Array<string | null | undefined>, actorUserId: string, contactId?: string): Promise<void> {
  const asked = e164s(numbers);
  const lift = { liftedAt: new Date(), liftedBy: actorUserId };
  if (asked.length) {
    const lifted = await tx
      .update(doNotCallNumbers)
      .set(lift)
      .where(and(inArray(doNotCallNumbers.e164, asked), isNull(doNotCallNumbers.liftedAt)))
      .returning({ e164: doNotCallNumbers.e164, refusalId: doNotCallNumbers.sourceRef });
    for (const { e164, refusalId } of lifted) {
      await writeAudit(tx, { actorUserId, action: "phone_number.calls_allowed", entityType: "phone_number", entityId: refusalId, after: { e164 } });
    }
  }
  const flagged = [asked.length ? inArray(providerCallFlags.number, asked) : undefined, contactId ? eq(providerCallFlags.contactId, contactId) : undefined].filter((c) => c !== undefined);
  const flags = flagged.length
    ? await tx
        .update(providerCallFlags)
        .set({ allowedAt: new Date(), allowedBy: actorUserId })
        .where(and(isNull(providerCallFlags.allowedAt), or(...flagged)))
        .returning({ number: providerCallFlags.number, provider: providerCallFlags.provider, contactId: providerCallFlags.contactId })
    : [];
  for (const { number, provider, contactId: person } of flags) {
    const subject = person ? { entityType: "contact", entityId: person } : { entityType: "phone_number", entityId: provider };
    await writeAudit(tx, { actorUserId, action: `${subject.entityType}.provider_flag_allowed`, ...subject, after: { provider, number } });
  }
  const about = [asked.length ? inArray(clientRefusals.e164, asked) : undefined, contactId ? eq(clientRefusals.contactId, contactId) : undefined].filter((c) => c !== undefined);
  if (!about.length) return;
  const clients = await tx
    .update(clientRefusals)
    .set(lift)
    .where(and(isNull(clientRefusals.liftedAt), or(...about)))
    .returning({ e164: clientRefusals.e164, contactId: clientRefusals.contactId, refusalId: clientRefusals.refusalId, client: clientRefusals.clientId });
  for (const { e164, contactId: person, refusalId, client } of clients) {
    const subject = person ? { entityType: "contact", entityId: person } : { entityType: "phone_number", entityId: refusalId };
    await writeAudit(tx, { actorUserId, action: `${subject.entityType}.client_calls_allowed`, ...subject, after: { client, ...(e164 ? { e164 } : {}) } });
  }
}

/**
 * Call before the person's record is deleted. Their own refused numbers stay and nothing else about them
 * (no name, address or company), so adding them again does not make them callable. Their switchboard is
 * not kept: it is many people's.
 */
export async function keepRefusals(tx: DbOrTx, contactId: string, actorUserId: string): Promise<void> {
  const [person] = await tx.select({ phone: contacts.phone, directPhone: contacts.directPhone, doNotCall: contacts.doNotCall }).from(contacts).where(eq(contacts.id, contactId)).limit(1);
  const own = e164s([person?.phone, person?.directPhone]);
  if (!person || !own.length) return;
  if (person.doNotCall) {
    // Flagged by a provider, perhaps on another number: a manager still has to allow these.
    const provider = await flaggedBy(tx, own, contactId);
    if (provider) await tx.insert(providerCallFlags).values(own.map((number) => ({ number, provider }))).onConflictDoNothing();
    const block = { source: "fennec", sourceRef: contactId, reason: null, blockedAt: new Date(), liftedAt: null, liftedBy: null };
    const kept = await tx
      .insert(doNotCallNumbers)
      .values(own.map((e164) => ({ e164, ...block })))
      .onConflictDoUpdate({ target: doNotCallNumbers.e164, set: block, setWhere: isNotNull(doNotCallNumbers.liftedAt) })
      .returning({ e164: doNotCallNumbers.e164 });
    for (const { e164 } of kept) {
      await writeAudit(tx, { actorUserId, action: "phone_number.do_not_call", entityType: "phone_number", entityId: contactId, after: { e164, by: "fennec", source: "contact-deleted" } });
    }
  }
  const refusals = await tx.select().from(clientRefusals).where(and(eq(clientRefusals.contactId, contactId), isNull(clientRefusals.liftedAt)));
  for (const r of refusals) {
    for (const e164 of own) {
      await tx
        .insert(clientRefusals)
        // Its own key: the refusal's row about this number may be there already, lifted by a colleague of theirs.
        .values({ id: newId("crf"), refusalId: `${r.refusalId}:${contactId}`, clientId: r.clientId, clientName: r.clientName, e164, refusedAt: r.refusedAt });
    }
  }
}
