import { eq, inArray } from "drizzle-orm";
import { parseRecordRef, recordPath, recordRef, type SuiteMaySeeRequest, type SuiteRecord } from "@codefox/shared/contracts/suite-graph.ts";
import { env, features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { companies, contacts, deals, documents, pipelineStages } from "@/db/schema";
import { domainOfUrl } from "@/modules/brand-kit/scrape";
import { seesConfidential } from "@/modules/client-record/documents";
import type { Reader } from "./person";

/**
 * Which of these Fennec records may this person see (the suite graph's
 * `may_see`, Library phase 4), each described as Library shows it.
 *
 * Fennec has no per-record visibility, deliberately:
 * a small team works from one record. So a person who got this far (an active
 * member Admin lets in, see `./person.ts`) may see every company, contact and
 * deal that exists. Documents are the one exception: a confidential one is
 * seen only by those `confidential_documents_visible_to` lets see it, and none
 * at all while the documents module is off. A record that does not exist, or
 * may not be seen, is simply left out: Library never learns which.
 *
 * `find` describes what it found through here too, so it can never answer a
 * record `may_see` would not.
 */

const MAX_TEXT = 300;

/** The record on this instance's origin. */
const urlOf = (path: string) => `${env().APP_ORIGIN.replace(/\/+$/, "")}${path}`;
const line = (value: string | null | undefined) => (value?.trim() ? value.trim().slice(0, MAX_TEXT) : null);
const personName = (first: string | null, last: string | null, email: string | null) => [first, last].filter(Boolean).join(" ").trim() || email || "Unnamed";

/** The records named by `refs` that this person may see, in the order asked. */
export async function describeRecords(db: DbOrTx, reader: Reader, refs: ReadonlyArray<{ type: string; id: string }>): Promise<SuiteRecord[]> {
  const idsOf = (type: string) => [...new Set(refs.filter((r) => r.type === type).map((r) => r.id))];
  const [companyRows, contactRows, dealRows, documentRows] = await Promise.all([
    describeCompanies(db, idsOf("company")),
    describeContacts(db, idsOf("contact")),
    describeDeals(db, idsOf("deal")),
    describeDocuments(db, reader, idsOf("document")),
  ]);
  const found = new Map([...companyRows, ...contactRows, ...dealRows, ...documentRows].map((r) => [r.ref, r]));
  return refs.flatMap((r) => found.get(recordRef(r)) ?? []);
}

async function describeCompanies(db: DbOrTx, ids: string[]): Promise<SuiteRecord[]> {
  if (ids.length === 0) return [];
  const rows = await db.select({ id: companies.id, name: companies.name, website: companies.website }).from(companies).where(inArray(companies.id, ids));
  return rows.map((c) => ({
    ref: recordRef({ type: "company", id: c.id }),
    title: line(c.name) ?? "Unnamed company",
    detail: c.website ? (domainOfUrl(c.website) ?? null) : null,
    url: urlOf(recordPath({ app: "fennec", type: "company", id: c.id })!),
  }));
}

async function describeContacts(db: DbOrTx, ids: string[]): Promise<SuiteRecord[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.email, company: companies.name })
    .from(contacts)
    .leftJoin(companies, eq(companies.id, contacts.companyId))
    .where(inArray(contacts.id, ids));
  return rows.map((c) => ({
    ref: recordRef({ type: "contact", id: c.id }),
    title: line(personName(c.firstName, c.lastName, c.email)) ?? "Unnamed",
    detail: line(c.company),
    url: urlOf(recordPath({ app: "fennec", type: "contact", id: c.id })!),
  }));
}

async function describeDeals(db: DbOrTx, ids: string[]): Promise<SuiteRecord[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select({ id: deals.id, title: deals.title, status: deals.status, stage: pipelineStages.name })
    .from(deals)
    .leftJoin(pipelineStages, eq(pipelineStages.id, deals.stageId))
    .where(inArray(deals.id, ids));
  return rows.map((d) => ({
    ref: recordRef({ type: "deal", id: d.id }),
    title: line(d.title) ?? "Untitled opportunity",
    detail: line(d.stage),
    url: urlOf(recordPath({ app: "fennec", type: "deal", id: d.id })!),
    state: d.status,
  }));
}

/** A document has no page of its own: it is on its deal's page when it has one, else its company's. */
async function describeDocuments(db: DbOrTx, reader: Reader, ids: string[]): Promise<SuiteRecord[]> {
  if (ids.length === 0 || !features.module("documents")) return [];
  const sees = await seesConfidential(db, reader);
  const rows = await db
    .select({ id: documents.id, title: documents.title, status: documents.status, confidential: documents.confidential, companyId: documents.companyId, dealId: documents.dealId, company: companies.name })
    .from(documents)
    .innerJoin(companies, eq(companies.id, documents.companyId))
    .where(inArray(documents.id, ids));
  return rows
    .filter((d) => sees || !d.confidential)
    .map((d) => ({
      ref: recordRef({ type: "document", id: d.id }),
      title: line(d.title) ?? "Untitled document",
      detail: line(d.company),
      url: urlOf(`${d.dealId ? `/deals/${encodeURIComponent(d.dealId)}` : `/companies/${encodeURIComponent(d.companyId)}`}#documents`),
      state: d.status,
    }));
}

/** `may_see`: the refs asked about that this person may see. */
export function maySee(db: DbOrTx, reader: Reader, request: SuiteMaySeeRequest): Promise<SuiteRecord[]> {
  return describeRecords(db, reader, request.refs.flatMap((r) => parseRecordRef("fennec", r) ?? []));
}
