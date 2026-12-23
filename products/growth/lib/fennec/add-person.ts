import { eq } from "drizzle-orm";
import {
  GROWTH_UNSUBSCRIBE_REASONS,
  type GrowthPersonLeadRequest,
} from "@codefox/shared/contracts/growth-fennec.ts";
import type { Refused } from "@/lib/access/manage";
import { getContact } from "@/lib/audience/contacts";
import { suppressionOf } from "@/lib/audience/suppressions";
import { SOURCE_COPY } from "@/lib/audience/words";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import { env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { fennecLink } from "@/lib/db/schema";
import { askFennec } from "./client";
import { contactsChanged, leadFromPerson } from "@codefox/shared/suite/fennec-growth-messages.ts";
import { applyContacts } from "./mirror";
import { isMirrored } from "./owned";
import { linked, linkState } from "./state";
import { ADD_PERSON_NOTE_MAX, ADD_PERSON_REFUSE, FENNEC_ACTIONS, TROUBLE_COPY } from "./words";

/**
 * Only by a person's press or a tool acting as a person, never by a rule. Fennec links somebody it has
 * already by address and fills only what is blank. On the do-not-mail list here, they arrive
 * unsubscribed there. Growth then takes Fennec's picture of them at once; if Fennec does not answer
 * that, the mirror's next read does it.
 */
export async function addPersonToFennec(
  db: Db,
  by: User,
  contactId: string,
  input: { firstName?: string; lastName?: string; company?: string; note?: string } = {},
  now: Date = new Date(),
): Promise<Refused | { leadId: string; url: string; created: boolean }> {
  if (!linked()) return { error: ADD_PERSON_REFUSE.alone };
  const contact = await getContact(db, contactId);
  if (!contact) return { error: ADD_PERSON_REFUSE.notFound };
  if (isMirrored(contact)) return { error: ADD_PERSON_REFUSE.mirrored };
  if (contact.archivedAt) return { error: ADD_PERSON_REFUSE.archived };
  const text = (typed: string | undefined, held: string | null) => (typed ?? held ?? "").trim() || null;
  const firstName = text(input.firstName, contact.firstName);
  const lastName = text(input.lastName, contact.lastName);
  const company = text(input.company, contact.company);
  const note = input.note?.trim() || null;
  if (!firstName) return { error: ADD_PERSON_REFUSE.firstName };
  if (firstName.length > 200 || (lastName?.length ?? 0) > 200 || (company?.length ?? 0) > 300) return { error: ADD_PERSON_REFUSE.long };
  if (note && note.length > ADD_PERSON_NOTE_MAX) return { error: ADD_PERSON_REFUSE.note };
  const no = await suppressionOf(db, contact.normalizedEmail);

  const request: GrowthPersonLeadRequest = {
    personId: contact.id,
    personUrl: `${env().BASE_URL.replace(/\/+$/, "")}/contacts/${encodeURIComponent(contact.id)}`,
    email: contact.normalizedEmail,
    firstName,
    lastName,
    company,
    arrived: SOURCE_COPY[contact.source],
    note,
    staffEmail: by.email,
    doNotMail: no && !no.removedAt ? { reason: GROWTH_UNSUBSCRIBE_REASONS.find((r) => r === no.reason) ?? "manual", at: no.createdAt.toISOString() } : null,
  };
  const asked = await askFennec(leadFromPerson, request);
  if (!asked.ok) {
    if (asked.why === "off") return { error: ADD_PERSON_REFUSE.alone };
    return { error: asked.status === 404 ? ADD_PERSON_REFUSE.older : ADD_PERSON_REFUSE.failed(TROUBLE_COPY[asked.why]) };
  }
  const lead = asked.data;
  const theirs = await askFennec(contactsChanged, { ids: [lead.contactId] });
  await linkState(db);
  await db.transaction(async (tx) => {
    // The mirror applies on the locked state row, so a read of Fennec never applies the same person beside
    // this.
    await tx.select({ id: fennecLink.id }).from(fennecLink).where(eq(fennecLink.id, 1)).for("update");
    if (theirs.ok) await applyContacts(tx, theirs.data.contacts, now);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: FENNEC_ACTIONS.personAdded, targetType: "contact", targetId: contact.id, meta: { created: lead.created } });
  });
  return { leadId: lead.leadId, url: lead.url, created: lead.created };
}
