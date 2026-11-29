import { and, eq, isNull, or, sql } from "drizzle-orm";
import { CONTACT_LOOKUP_MAX_MATCHES, type ContactMatch } from "@codefox/shared/contracts/contact-lookup.ts";
import { normalizePhone } from "@/common/normalize";
import { env } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { companies, contacts } from "@/db/schema";
import { standingOf } from "@/modules/contacts/standing";

/**
 * Who is on this number, for Cape's ringing card and calls list (stage 9, plan 06 P3).
 *
 * Wider than call attribution on purpose: `normalized_phone` (the mobile, the identity key) AND the HQ and direct
 * lines, normalised at query time. Attribution never matches an HQ number because a switchboard is shared and
 * filing a call on the wrong colleague is a silent error; here a switchboard match is shown to a person as "2
 * contacts in Fennec" with a picker, which is exactly the honest answer. Exact E.164 after normalising — a digit
 * suffix only narrows the scan. Archived contacts are left out, unless they are do-not-call: Cape asks before every
 * dial and dials on a "nobody do-not-call here" answer (Cape full review, outbound C1), so a person who asked not to
 * be called keeps saying so after their record is archived (review F6). At most five, the mobile matches first.
 */
export async function findContactsForCape(db: DbOrTx, e164: string): Promise<ContactMatch[]> {
  const sig = e164.replace(/\D/g, "").slice(-8);
  const digits = (col: typeof contacts.hqPhone | typeof contacts.directPhone) => sql`regexp_replace(coalesce(${col}, ''), '[^0-9]', '', 'g')`;
  const rows = await db
    .select({
      id: contacts.id,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      normalizedPhone: contacts.normalizedPhone,
      hqPhone: contacts.hqPhone,
      directPhone: contacts.directPhone,
      doNotCall: contacts.doNotCall,
      company: companies.name,
      companyId: companies.id,
    })
    .from(contacts)
    .leftJoin(companies, eq(companies.id, contacts.companyId))
    .where(
      and(
        or(isNull(contacts.archivedAt), eq(contacts.doNotCall, true)),
        or(
          eq(contacts.normalizedPhone, e164),
          sql`${digits(contacts.hqPhone)} LIKE ${"%" + sig}`,
          sql`${digits(contacts.directPhone)} LIKE ${"%" + sig}`,
        ),
      ),
    )
    .orderBy(contacts.firstName, contacts.lastName, contacts.id)
    .limit(100);

  const mobile = rows.filter((r) => r.normalizedPhone === e164);
  const lines = rows.filter(
    (r) => r.normalizedPhone !== e164 && (normalizePhone(r.hqPhone) === e164 || normalizePhone(r.directPhone) === e164),
  );
  const chosen = [...mobile, ...lines].slice(0, CONTACT_LOOKUP_MAX_MATCHES);

  const origin = env().APP_ORIGIN.replace(/\/+$/, "");
  const out: ContactMatch[] = [];
  for (const r of chosen) {
    const { ownerEmail, ...record } = await standingOf(db, r.id);
    out.push({
      contactId: r.id,
      name: `${r.firstName} ${r.lastName}`.trim() || r.firstName,
      company: r.company ?? null,
      // Null with no company: the join names the company the lookup already names, nothing more.
      companyId: r.companyId ?? null,
      url: `${origin}/contacts/${encodeURIComponent(r.id)}`,
      ownerEmail,
      doNotCall: r.doNotCall,
      record,
    });
  }
  return out;
}
