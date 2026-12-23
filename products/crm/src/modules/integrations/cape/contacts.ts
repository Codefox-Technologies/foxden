import { sql } from "drizzle-orm";
import type { CapeContactsRequest, CapeContactsResponse } from "@codefox/shared/contracts/contact-lookup.ts";
import { normalizeEmail } from "@/common/normalize";
import type { Db } from "@/db/client";
import { writeAudit } from "@/modules/activities/service";
import { activeUserIdByEmail } from "@/modules/auth/members";
import { splitName } from "@/modules/capture/service";
import { findByNormalizedIdentity } from "@/modules/contacts/repository";
import { createOrMergeContact } from "@/modules/contacts/service";
import { contactInputSchema } from "@/modules/contacts/validation";
import { findContactsForCape } from "./lookup";

/**
 * Each person nobody here has, on any of their numbers or their email, becomes a contact (first number the
 * mobile, second the direct line). A person already here, archived ones included, is answered as known and
 * never filled in, overwritten or brought back. No lead is opened and nobody is told. One lock for the
 * whole door, so two presses at once cannot both find the same person missing.
 */
export async function contactsFromCape(db: Db, input: CapeContactsRequest): Promise<CapeContactsResponse> {
  const presser = await activeUserIdByEmail(db, input.staffEmail);
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('cape:contacts'))`);
    const results: CapeContactsResponse["results"] = [];
    let created = 0;
    for (const person of input.people) {
      let known: string | null = (await findByNormalizedIdentity(tx, normalizeEmail(person.email ?? ""), null))?.id ?? null;
      for (const e164 of person.numbers) {
        if (known) break;
        known = (await findByNormalizedIdentity(tx, null, e164))?.id ?? (await findContactsForCape(tx, e164)).matches[0]?.contactId ?? null;
      }
      if (known) {
        results.push({ ref: person.ref, contactId: known, created: false });
        continue;
      }
      const { firstName, lastName } = splitName(person.name);
      const made = await createOrMergeContact(
        tx,
        contactInputSchema.parse({
          firstName: firstName.slice(0, 120),
          lastName: lastName.slice(0, 120),
          email: person.email ?? undefined,
          phone: person.numbers[0],
          directPhone: person.numbers[1],
          companyName: person.company?.slice(0, 200) || undefined,
          source: "import",
          sourceDetail: "cape-contacts",
        }),
        { actorUserId: presser },
      );
      results.push({ ref: person.ref, contactId: made.contactId, created: made.created });
      if (made.created) created += 1;
    }
    await writeAudit(tx, {
      actorUserId: presser,
      action: "contacts.from_cape",
      entityType: "contact",
      entityId: results[0]?.contactId ?? "none",
      after: { offered: input.people.length, created, addedBy: input.staffEmail },
    });
    return { results };
  });
}
