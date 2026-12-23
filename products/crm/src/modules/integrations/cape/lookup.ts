import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { CONTACT_LOOKUP_MAX_MATCHES, type ContactMatch, type ContactNumbersResponse } from "@codefox/shared/contracts/contact-lookup.ts";
import { normalizePhone } from "@/common/normalize";
import { env } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { companies, contacts } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { blockedNumbers, refusedClientIds } from "@/modules/calls/blocked-numbers";
import { standingOf } from "@/modules/contacts/standing";

/**
 * Wider than call attribution on purpose: also the HQ and direct lines, because a person picks among the
 * matches, while attribution must never file a call on a shared switchboard. Exact E.164 after
 * normalising; the digits only narrow the scan. Archived contacts are left out unless they are
 * do-not-call: Cape dials on a "nobody do-not-call here" answer. `doNotCall` is the number's own answer,
 * and Cape ends the block it took from Fennec only when it is no, so a marked person never falls past the
 * hundred read, and one past the five takes the fifth place: an older Cape reads only the matches' flags.
 * `refusedClients` are the Cape clients the number is refused for alone.
 */
export async function findContactsForCape(db: DbOrTx, e164: string): Promise<{ matches: ContactMatch[]; doNotCall: boolean; refusedClients: string[] }> {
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
    .orderBy(desc(contacts.doNotCall), contacts.firstName, contacts.lastName, contacts.id)
    .limit(100);

  const mobile = rows.filter((r) => r.normalizedPhone === e164);
  const lines = rows.filter(
    (r) => r.normalizedPhone !== e164 && (normalizePhone(r.hqPhone) === e164 || normalizePhone(r.directPhone) === e164),
  );
  // Marked people were read first, but are shown in the usual order.
  const everyone = [...mobile, ...lines.sort((a, b) => a.firstName.localeCompare(b.firstName) || a.lastName.localeCompare(b.lastName))];
  const chosen = everyone.slice(0, CONTACT_LOOKUP_MAX_MATCHES);
  const marked = everyone.find((r) => r.doNotCall);
  if (marked && !chosen.some((r) => r.doNotCall)) chosen[chosen.length - 1] = marked;

  const origin = env().APP_ORIGIN.replace(/\/+$/, "");
  const out: ContactMatch[] = [];
  for (const r of chosen) {
    const { ownerEmail, ...record } = await standingOf(db, r.id);
    out.push({
      contactId: r.id,
      name: `${r.firstName} ${r.lastName}`.trim() || r.firstName,
      company: r.company ?? null,
      companyId: r.companyId ?? null,
      url: `${origin}/contacts/${encodeURIComponent(r.id)}`,
      ownerEmail,
      doNotCall: r.doNotCall,
      record,
    });
  }
  return { matches: out, doNotCall: Boolean(marked) || (await blockedNumbers(db, [e164])).size > 0, refusedClients: await refusedClientIds(db, e164) };
}

/**
 * The mobile first, then the direct line, then the switchboard, each once. An archived or unknown contact
 * is not found. Each read is one audit row naming the product that asked (`contact.numbers_read`).
 */
export async function contactNumbersForCape(db: DbOrTx, contactId: string, asker: "cape" | "culpeo"): Promise<ContactNumbersResponse> {
  const [r] = await db
    .select({ phone: contacts.normalizedPhone, raw: contacts.phone, direct: contacts.directPhone, hq: contacts.hqPhone, doNotCall: contacts.doNotCall })
    .from(contacts)
    .where(and(eq(contacts.id, contactId), isNull(contacts.archivedAt)))
    .limit(1);
  if (!r) return { found: false, doNotCall: false, numbers: [] };
  const numbers: ContactNumbersResponse["numbers"] = [];
  for (const [value, label] of [[r.phone ?? normalizePhone(r.raw), "Mobile"], [normalizePhone(r.direct), "Direct"], [normalizePhone(r.hq), "Switchboard"]] as const) {
    if (value && /^\+[1-9]\d{6,14}$/.test(value) && !numbers.some((n) => n.e164 === value)) numbers.push({ e164: value, label });
  }
  await writeAudit(db, { actorUserId: null, action: "contact.numbers_read", entityType: "contact", entityId: contactId, after: { by: asker, numbers: numbers.length } });
  return { found: true, doNotCall: r.doNotCall, numbers };
}
