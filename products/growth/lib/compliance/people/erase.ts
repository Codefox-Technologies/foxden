import { asc, inArray } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { eraseRow } from "@/lib/audience/contacts";
import { suppressAddresses } from "@/lib/audience/suppressions";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { contacts } from "@/lib/db/schema";
import { fennecUrlOf, isMirrored } from "@/lib/fennec/owned";
import { ERASE_COPY } from "./copy";
import { releaseEraseAsksIn } from "./erase-asks";
import { findPerson, personAreas } from "./find";
import { subjectKey, subjectOf, type SubjectInput } from "./subject";

/**
 * Erase a person: everything the record showed, in one transaction, for a person who can manage Growth. Refused when
 * the record changed since it was drawn. A contact Fennec manages is left, and said. The address goes on Do not mail,
 * so nothing mails them again. The one log entry names the contacts by id and the subject by its key, never the
 * address.
 */

export interface Erased {
  erased: number;
  /** Contacts Fennec manages, left here: erase them in Fennec. */
  left: Array<{ name: string; url: string | null }>;
  sections: number;
}

/** A "Request received on" date: a day, not after today. */
export function readReceived(raw: unknown, now: Date = new Date()): string | null | { error: string } {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(raw) || Number.isNaN(Date.parse(`${raw}T00:00:00Z`))) return { error: ERASE_COPY.receivedBad };
  if (raw > now.toISOString().slice(0, 10)) return { error: ERASE_COPY.receivedFuture };
  return raw;
}

export async function erasePerson(db: Db, by: User, input: SubjectInput, opts: { fingerprint: string; received?: unknown }): Promise<Refused | Erased> {
  if (by.kind === "agent" || !canManage(by)) return { error: ERASE_COPY.refuse };
  const received = readReceived(opts.received);
  if (received && typeof received === "object") return received;
  const done = await db.transaction(async (tx) => {
    // The record is read again inside the erase, its contacts locked first, so what is erased is what the person saw.
    const first = await subjectOf(tx, input);
    const rows = first.contactIds.length ? await tx.select().from(contacts).where(inArray(contacts.id, [...first.contactIds])).orderBy(asc(contacts.id)).for("update") : [];
    const subject = await subjectOf(tx, input);
    const record = await findPerson(tx, subject, input.email);
    if (record.fingerprint !== opts.fingerprint || subject.contactIds.join() !== first.contactIds.join()) return { error: ERASE_COPY.changed };
    const held = record.sections.filter((s) => s.found);
    const left: Erased["left"] = [];
    // A contact Fennec manages stays here with what is tied to it (its id, its exact address) until it is erased in Fennec.
    const leftContacts = { contactIds: [] as string[], addresses: [] as string[] };
    const releases: Array<{ id: string; documentId: string | null }> = [];
    let erased = 0;
    for (const contact of rows) {
      if (isMirrored(contact) && !contact.fennecGoneAt) {
        left.push({ name: [contact.firstName, contact.lastName].filter(Boolean).join(" ") || "Their contact", url: fennecUrlOf(contact) });
        leftContacts.contactIds.push(contact.id);
        leftContacts.addresses.push(contact.normalizedEmail);
        continue;
      }
      const r = await eraseRow(tx, contact, { type: "user", id: by.id }, { via: "compliance", ...(contact.fennecGoneAt ? { fennec: "gone" } : {}) });
      releases.push(...r.releases);
      erased++;
    }
    // Whatever was or was not on the list, the address (and each matched contact's) stays there now, so nothing mails them again.
    const addresses = [...new Set([input.email, ...rows.map((c) => c.normalizedEmail)])];
    await suppressAddresses(tx, addresses.map((normalizedEmail) => ({ normalizedEmail, reason: "unsubscribed" as const, source: "erase" as const, by: by.id })));
    let unattached = 0;
    const after: Array<(db: Db) => Promise<unknown>> = [];
    for (const { person } of personAreas()) {
      const r = (await person.erase?.(tx, subject, leftContacts)) ?? 0;
      if (typeof r === "number") unattached += r;
      else {
        unattached += r.erased;
        if (r.after) after.push(r.after);
      }
    }
    await writeAudit(tx, {
      actor: { type: "user", id: by.id },
      action: "compliance.person_erased",
      targetType: "person",
      meta: {
        contact_ids: subject.contactIds.join(",") || null,
        subject_key: subjectKey(input.email),
        sections: held.length,
        rows: held.reduce((n, s) => n + (s.found?.count ?? 0), 0),
        received: received ?? null,
        fennec_left: left.length,
        erased_contacts: erased,
        unattached,
      },
    });
    // Only when it named no handle this erase left.
    await releaseEraseAsksIn(tx, by, input, { fennecLeft: left.length });
    return { erased, left, releases, after, sections: held.length };
  });
  if ("error" in done) return done;
  // A release of theirs still out in the signature service is voided now; the row already keeps nothing of them.
  if (done.releases.length) await (await import("@/lib/studio/corsac/releases")).voidErased(db, done.releases);
  // What each area must do once the erase has committed (a release out for signature voided in Corsac).
  for (const step of done.after) await step(db);
  return { erased: done.erased, left: done.left, sections: done.sections };
}

export async function fennecManaged(db: Db, ids: readonly string[]): Promise<Array<{ name: string; url: string | null }>> {
  if (!ids.length) return [];
  const rows = await db.select().from(contacts).where(inArray(contacts.id, [...ids]));
  return rows.filter((c) => isMirrored(c) && !c.fennecGoneAt).map((c) => ({ name: [c.firstName, c.lastName].filter(Boolean).join(" ") || "Their contact", url: fennecUrlOf(c) }));
}
