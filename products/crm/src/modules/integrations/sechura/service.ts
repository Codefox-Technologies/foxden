import { and, eq, ilike, isNotNull, isNull } from "drizzle-orm";
import {
  SECHURA_COMPANIES_MAX,
  SECHURA_COMPANY_PEOPLE_MAX,
  type SechuraCompaniesRequest,
  type SechuraCompaniesResponse,
  type SechuraCompany,
  type SechuraCompanyRequest,
  type SechuraCompanyResponse,
  type SechuraDealResponse,
} from "@codefox/shared/contracts/fennec-sechura.ts";
import { env } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { companies, contacts, deals, users } from "@/db/schema";
import { mayReadByEmail } from "@/modules/suite-read/person";

const origin = () => env().APP_ORIGIN.replace(/\/+$/, "");

const answer = (row: { id: string; name: string; website: string | null; location: string | null }): SechuraCompany => ({
  id: row.id,
  name: row.name,
  website: row.website,
  location: row.location,
  url: `${origin()}/companies/${encodeURIComponent(row.id)}`,
});

const columns = { id: companies.id, name: companies.name, website: companies.website, location: companies.location };

/** A picker's worth, by name; the website and region tell two of one name apart. */
export async function findCompaniesForSechura(db: DbOrTx, input: SechuraCompaniesRequest): Promise<SechuraCompaniesResponse> {
  if (!(await mayReadByEmail(db, input.viewerEmail))) return { state: "no_access" };
  const rows = await db
    .select(columns)
    .from(companies)
    .where(ilike(companies.name, `%${input.q}%`))
    .orderBy(companies.name, companies.id)
    .limit(SECHURA_COMPANIES_MAX);
  return { state: "found", companies: rows.map(answer) };
}

/** As Fennec holds it now. With `people`, the company's live contacts who have an email address. */
export async function companyForSechura(db: DbOrTx, input: SechuraCompanyRequest): Promise<SechuraCompanyResponse> {
  if (!(await mayReadByEmail(db, input.viewerEmail))) return { state: "no_access" };
  const [row] = await db.select(columns).from(companies).where(eq(companies.id, input.companyId)).limit(1);
  if (!row) return { state: "gone" };
  if (!input.people) return { state: "found", company: answer(row), people: [], more: false };
  const people = await db
    .select({ contactId: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.normalizedEmail })
    .from(contacts)
    .where(and(eq(contacts.companyId, row.id), isNull(contacts.archivedAt), isNotNull(contacts.normalizedEmail)))
    .orderBy(contacts.firstName, contacts.lastName, contacts.id)
    .limit(SECHURA_COMPANY_PEOPLE_MAX + 1);
  return {
    state: "found",
    company: answer(row),
    people: people.slice(0, SECHURA_COMPANY_PEOPLE_MAX).flatMap((p) =>
      p.email ? [{ contactId: p.contactId, name: `${p.firstName} ${p.lastName}`.trim() || p.email, email: p.email }] : [],
    ),
    more: people.length > SECHURA_COMPANY_PEOPLE_MAX,
  };
}

/**
 * Nobody is looking when this is asked, so it names nobody and says who and what of a won deal alone: of
 * an open or a lost one, only that it is.
 */
export async function dealForSechura(db: DbOrTx, dealId: string): Promise<SechuraDealResponse> {
  const [row] = await db
    .select({
      status: deals.status,
      valueCentimes: deals.valueCentimes,
      currency: deals.currency,
      title: deals.title,
      companyId: companies.id,
      companyName: companies.name,
      companyWebsite: companies.website,
      companyLocation: companies.location,
      ownerEmail: users.email,
    })
    .from(deals)
    .leftJoin(companies, eq(companies.id, deals.companyId))
    // The owner, unless they have left.
    .leftJoin(users, and(eq(users.id, deals.ownerId), isNull(users.disabledAt)))
    .where(eq(deals.id, dealId))
    .limit(1);
  if (!row) return { state: "gone" };
  if (row.status !== "won") return { state: row.status };
  const company =
    row.companyId && row.companyName
      ? answer({ id: row.companyId, name: row.companyName, website: row.companyWebsite, location: row.companyLocation })
      : null;
  return {
    state: "won",
    title: row.title,
    value: row.valueCentimes === null ? null : Number(row.valueCentimes),
    currency: row.currency,
    company: company && { id: company.id, name: company.name, url: company.url },
    ownerEmail: row.ownerEmail?.toLowerCase() ?? null,
  };
}
