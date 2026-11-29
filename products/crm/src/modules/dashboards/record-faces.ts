import { eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { companies, contacts, deals, leads, pipelineStages, users } from "@/db/schema";
import { formatCentimes } from "@/common/money";
import { companyLogo } from "@/modules/brand-kit/logo";
import { personAvatar } from "@/modules/contacts/avatar";

/**
 * What the records page behind a dashboard number draws beside each row, in
 * the Leads list's shape: the person's face or the company's logo, the line
 * under the name, the company, the stage and the owner. Read apart from
 * `listReportRecords` and the Sales cycle drill, by the page each row opens,
 * so `run_report` over MCP keeps its id, label and link, and no count can move.
 */

export type FaceKind = "lead" | "deal" | "contact" | "company";

export interface RecordFace {
  kind: FaceKind;
  id: string;
  /** The record's own name: the person, the opportunity or the company. */
  name: string;
  /** A person's photo; null for an opportunity or a company, which wear their company's logo. */
  photo: string | null;
  /** Under the name: the person's job title, the opportunity's value, the company's region. */
  detail: string | null;
  company: { id: string; name: string; logo: string | null; location: string | null } | null;
  /** A lead's status slug, or an opportunity's stage and whether it is open, won or lost. */
  stage: { lead: string } | { name: string; status: string } | null;
  owner: { name: string; email: string } | null;
  createdAt: Date;
}

const PATHS: Record<string, FaceKind> = { leads: "lead", deals: "deal", contacts: "contact", companies: "company" };
const PATH_OF: Record<FaceKind, string> = { lead: "leads", deal: "deals", contact: "contacts", company: "companies" };

/** The record a row's link opens, when it is one of the four with a face. */
export function faceOf(href: string | null | undefined): { kind: FaceKind; id: string } | null {
  const match = /^\/(leads|deals|contacts|companies)\/([^/?#]+)$/.exec(href ?? "");
  return match ? { kind: PATHS[match[1]!]!, id: decodeURIComponent(match[2]!) } : null;
}

const fullName = (first: string | null, last: string | null) => `${first ?? ""} ${last ?? ""}`.trim();

/** Each link's face, keyed by the link. At most one query per kind, over the ids of one page. */
export async function recordFaces(db: DbOrTx, hrefs: ReadonlyArray<string | null | undefined>): Promise<Map<string, RecordFace>> {
  const ids: Record<FaceKind, Set<string>> = { lead: new Set(), deal: new Set(), contact: new Set(), company: new Set() };
  for (const href of hrefs) {
    const face = faceOf(href);
    if (face) ids[face.kind].add(face.id);
  }
  const list = (kind: FaceKind) => [...ids[kind]];
  const company = (row: { companyId: string | null; companyName: string | null; kit: unknown; companyLocation: string | null }) =>
    row.companyId && row.companyName
      ? { id: row.companyId, name: row.companyName, logo: companyLogo(row.kit), location: row.companyLocation }
      : null;
  const owner = (row: { ownerName: string | null; ownerEmail: string | null }) =>
    row.ownerName ? { name: row.ownerName, email: row.ownerEmail ?? "" } : null;
  const companyFields = {
    companyId: companies.id,
    companyName: companies.name,
    kit: companies.brandKit,
    companyLocation: companies.location,
  };
  const ownerFields = { ownerName: users.name, ownerEmail: users.email };

  const [leadRows, dealRows, contactRows, companyRows] = await Promise.all([
    ids.lead.size
      ? db
          .select({
            id: leads.id,
            status: leads.status,
            location: leads.location,
            createdAt: leads.createdAt,
            first: contacts.firstName,
            last: contacts.lastName,
            jobTitle: contacts.jobTitle,
            email: contacts.email,
            photo: contacts.avatarUrl,
            ...companyFields,
            ...ownerFields,
          })
          .from(leads)
          .innerJoin(contacts, eq(contacts.id, leads.contactId))
          .leftJoin(companies, eq(companies.id, leads.companyId))
          .leftJoin(users, eq(users.id, leads.ownerId))
          .where(inArray(leads.id, list("lead")))
      : [],
    ids.deal.size
      ? db
          .select({
            id: deals.id,
            title: deals.title,
            valueCentimes: deals.valueCentimes,
            currency: deals.currency,
            status: deals.status,
            createdAt: deals.createdAt,
            stage: pipelineStages.name,
            ...companyFields,
            ...ownerFields,
          })
          .from(deals)
          .leftJoin(pipelineStages, eq(pipelineStages.id, deals.stageId))
          .leftJoin(companies, eq(companies.id, deals.companyId))
          .leftJoin(users, eq(users.id, deals.ownerId))
          .where(inArray(deals.id, list("deal")))
      : [],
    ids.contact.size
      ? db
          .select({
            id: contacts.id,
            createdAt: contacts.createdAt,
            first: contacts.firstName,
            last: contacts.lastName,
            jobTitle: contacts.jobTitle,
            email: contacts.email,
            photo: contacts.avatarUrl,
            ...companyFields,
          })
          .from(contacts)
          .leftJoin(companies, eq(companies.id, contacts.companyId))
          .where(inArray(contacts.id, list("contact")))
      : [],
    ids.company.size
      ? db
          .select({
            id: companies.id,
            name: companies.name,
            kit: companies.brandKit,
            location: companies.location,
            createdAt: companies.createdAt,
            ...ownerFields,
          })
          .from(companies)
          .leftJoin(users, eq(users.id, companies.accountOwnerId))
          .where(inArray(companies.id, list("company")))
      : [],
  ]);

  const out = new Map<string, RecordFace>();
  const put = (face: RecordFace) => out.set(`/${PATH_OF[face.kind]}/${face.id}`, face);
  for (const r of leadRows) {
    put({
      kind: "lead",
      id: r.id,
      name: fullName(r.first, r.last) || r.email || r.id,
      photo: personAvatar(r.photo, r.email),
      detail: r.jobTitle,
      company: company(r),
      stage: { lead: r.status },
      owner: owner(r),
      createdAt: r.createdAt,
    });
  }
  for (const r of dealRows) {
    put({
      kind: "deal",
      id: r.id,
      name: r.title,
      photo: null,
      detail: r.valueCentimes === null ? null : formatCentimes(String(r.valueCentimes), r.currency),
      company: company(r),
      stage: r.stage ? { name: r.stage, status: r.status } : null,
      owner: owner(r),
      createdAt: r.createdAt,
    });
  }
  for (const r of contactRows) {
    put({
      kind: "contact",
      id: r.id,
      name: fullName(r.first, r.last) || r.email || r.id,
      photo: personAvatar(r.photo, r.email),
      detail: r.jobTitle,
      company: company(r),
      stage: null,
      owner: null,
      createdAt: r.createdAt,
    });
  }
  for (const r of companyRows) {
    put({
      kind: "company",
      id: r.id,
      name: r.name,
      photo: null,
      detail: r.location,
      company: { id: r.id, name: r.name, logo: companyLogo(r.kit), location: r.location },
      stage: null,
      owner: owner(r),
      createdAt: r.createdAt,
    });
  }
  return out;
}
