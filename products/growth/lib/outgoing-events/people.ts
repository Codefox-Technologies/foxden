import { and, eq, inArray, like } from "drizzle-orm";
import { createHash } from "node:crypto";
import type { DbOrTx } from "@/lib/db/client";
import { contacts, destinationPosts, topics, type ConsentBasis, type ConsentKind, type ConsentSource, type SuppressionReason, type SuppressionSource } from "@/lib/db/schema";
import { chosenFor, emitGrowthEvents, type EventContact } from "./emit";

/**
 * The people events' single places. Imports and Fennec's mirror make none: an import is one `import.finished`, and
 * Fennec says its own on the suite feed.
 */

export async function contactsFor(dbx: DbOrTx, ids: readonly string[]): Promise<Map<string, EventContact>> {
  if (ids.length === 0) return new Map();
  const rows = await dbx
    .select({ id: contacts.id, email: contacts.normalizedEmail, fennecId: contacts.fennecContactId })
    .from(contacts)
    .where(inArray(contacts.id, [...new Set(ids)]));
  return new Map(rows.map((r) => [r.id, r]));
}

export interface WrittenConsent {
  id: string;
  contactId: string;
  topicId: string;
  kind: ConsentKind;
  basis: ConsentBasis;
  source: ConsentSource;
  allTopics?: boolean;
}

/**
 * `contact.subscribed` for each subscribe and confirmation, `contact.unsubscribed` for each unsubscribe; never a
 * pending one (the sign-up's own event) and never an import's.
 */
export async function consentChanged(tx: DbOrTx, written: readonly WrittenConsent[]): Promise<void> {
  const told = written.filter((w) => w.source !== "import" && w.kind !== "pending");
  if (told.length === 0) return;
  if ((await chosenFor(tx, ["growth.contact.subscribed", "growth.contact.unsubscribed"])).length === 0) return;
  const people = await contactsFor(tx, told.map((w) => w.contactId));
  const names = new Map((await tx.select({ id: topics.id, name: topics.name }).from(topics).where(inArray(topics.id, [...new Set(told.map((w) => w.topicId))]))).map((t) => [t.id, t.name]));
  const source = (s: ConsentSource) => s as Exclude<ConsentSource, "import">;
  const joined = told.filter((w) => w.kind !== "unsubscribed");
  const left = told.filter((w) => w.kind === "unsubscribed");
  await emitGrowthEvents(
    tx,
    "growth.contact.subscribed",
    joined.map((w) => ({
      ref: `cev:${w.id}`,
      contact: people.get(w.contactId) ?? { id: w.contactId, email: null },
      subject: { topic_id: w.topicId },
      data: { topic_name: names.get(w.topicId) ?? "", confirmed: w.kind === "confirmed", basis: w.basis, source: source(w.source) },
    })),
  );
  await emitGrowthEvents(
    tx,
    "growth.contact.unsubscribed",
    left.map((w) => ({
      ref: `cev:${w.id}`,
      contact: people.get(w.contactId) ?? { id: w.contactId, email: null },
      subject: { topic_id: w.topicId },
      data: { topic_name: names.get(w.topicId) ?? "", source: source(w.source), all_topics: w.allTopics === true },
    })),
  );
}

/** The reference of an address put on the do-not-mail list: a digest, never the address, and when. */
export const suppressionRef = (normalizedEmail: string, at: Date): string => `sup:${addressDigest(normalizedEmail)}:${at.getTime()}`;
const addressDigest = (normalizedEmail: string): string => createHash("sha256").update(normalizedEmail).digest("hex").slice(0, 24);

/**
 * An erase: the `contact.suppressed` posts still waiting for the address from before it was a contact have no contact
 * id to go with, so they are found by the reference's digest. A contact's own go with it (ON DELETE CASCADE).
 */
export async function forgetAddressPosts(tx: DbOrTx, normalizedEmail: string): Promise<void> {
  await tx
    .delete(destinationPosts)
    .where(
      and(
        eq(destinationPosts.eventType, "growth.contact.suppressed"),
        inArray(destinationPosts.state, ["queued", "sending"]),
        like(destinationPosts.eventRef, `sup:${addressDigest(normalizedEmail)}:%`),
      ),
    );
}

/**
 * `contact.suppressed`, once for each address newly on the list; never for an import's. An address with no contact
 * names only the address, and only to a destination that carries addresses.
 */
export async function addressesSuppressed(tx: DbOrTx, all: ReadonlyArray<{ normalizedEmail: string; reason: SuppressionReason; source: SuppressionSource }>, at: Date = new Date()): Promise<void> {
  const entries = all.filter((e) => e.source !== "import");
  if (entries.length === 0) return;
  if ((await chosenFor(tx, ["growth.contact.suppressed"])).length === 0) return;
  const rows = await tx.select({ id: contacts.id, email: contacts.normalizedEmail, fennecId: contacts.fennecContactId }).from(contacts).where(inArray(contacts.normalizedEmail, entries.map((e) => e.normalizedEmail)));
  const byAddress = new Map(rows.map((r) => [r.email, r]));
  await emitGrowthEvents(
    tx,
    "growth.contact.suppressed",
    entries.map((e) => ({
      ref: suppressionRef(e.normalizedEmail, at),
      contact: byAddress.get(e.normalizedEmail) ?? { id: null, email: e.normalizedEmail },
      subject: {},
      data: { reason: e.reason },
      now: at,
    })),
  );
}
