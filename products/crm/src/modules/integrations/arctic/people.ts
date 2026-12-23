import { and, eq, inArray, isNull } from "drizzle-orm";
import { ARCTIC_PEOPLE_MAX_EMAILS, type ArcticPerson } from "@codefox/shared/contracts/arctic-fennec.ts";
import type { DbOrTx } from "@/db/client";
import { companies, contacts, deals } from "@/db/schema";
import { standingOf } from "@/modules/contacts/standing";
import { mayReadByEmail } from "@/modules/suite-read/person";

/**
 * For Arctic's person card and meeting header. An address nobody here has, or an archived contact's, is
 * left out. For `reader`, the person looking: nobody at all unless they are an active person here whom
 * Admin's access decision lets in. Every such person may open every record
 * (`modules/suite-read/may-see.ts`), so there is nothing further to narrow.
 */
export async function findPeopleForArctic(db: DbOrTx, reader: string, emails: readonly string[]): Promise<ArcticPerson[]> {
  if (!(await mayReadByEmail(db, reader))) return [];
  const wanted = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))].slice(0, ARCTIC_PEOPLE_MAX_EMAILS);
  if (!wanted.length) return [];
  const rows = await db
    .select({ id: contacts.id, email: contacts.normalizedEmail, company: companies.name, companyId: contacts.companyId })
    .from(contacts)
    .leftJoin(companies, eq(companies.id, contacts.companyId))
    .where(and(inArray(contacts.normalizedEmail, wanted), isNull(contacts.archivedAt)))
    .orderBy(contacts.normalizedEmail);

  const out: ArcticPerson[] = [];
  for (const r of rows) {
    if (!r.email) continue;
    // The owner's address stays here: Arctic shows a name, and routes nothing by it.
    const { ownerEmail: _ownerEmail, ...record } = await standingOf(db, r.id);
    const [deal] = record.kind === "deal" ? await db.select({ title: deals.title }).from(deals).where(eq(deals.id, record.id)).limit(1) : [];
    // Cut to what the contract carries, so one long name never fails the whole answer.
    out.push({ email: r.email, contactId: r.id, company: r.company?.slice(0, 300) ?? null, companyId: r.companyId, record, dealTitle: deal?.title.slice(0, 300) ?? null });
  }
  return out;
}
