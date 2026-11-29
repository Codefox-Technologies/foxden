import { and, desc, eq, ilike, ne, or } from "drizzle-orm";
import { recordTypesOf, type SuiteFindRequest, type SuiteRecord } from "@codefox/shared/contracts/suite-graph.ts";
import { features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { documents } from "@/db/schema";
import { seesConfidential } from "@/modules/client-record/documents";
import { parseQuery, searchRecords } from "@/modules/search/repository";
import { describeRecords } from "./may-see";
import type { Reader } from "./person";
import { documentPins } from "./pin";

/**
 * The suite graph's `find` (Library phase 4): a few Fennec records by a query,
 * for Library's link picker. It is the palette's search (`searchRecords`)
 * narrowed to companies, contacts and deals, plus documents by title under the
 * confidential rule, and only of the types asked for.
 *
 * What it found is described through `describeRecords`, the same reading
 * `may_see` answers with, so find never offers a record may-see would refuse.
 * The types take turns, so one busy type cannot crowd the others out of a
 * short answer.
 *
 * A document found carries its pin where it may go to a room (`./pin.ts`):
 * the latest version that may go outside, and its SHA-256. A query that is
 * exactly a document's id finds that document, which is how Library asks for
 * the pin of the one its picker offered.
 */

/** `%`, `_` and `\` are ILIKE wildcards; a query is text. */
const like = (word: string) => `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * Documents whose title holds every word of the query, or whose id the query is, most recently changed first.
 * Retired ones are not offered.
 */
async function findDocumentIds(db: DbOrTx, reader: Reader, q: string, limit: number): Promise<string[]> {
  const parsed = parseQuery(q);
  if (!parsed || !features.module("documents")) return [];
  const sees = await seesConfidential(db, reader);
  const rows = await db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        ne(documents.status, "retired"),
        sees ? undefined : eq(documents.confidential, false),
        or(eq(documents.id, q.trim()), and(...parsed.words.map((w) => ilike(documents.title, like(w))))),
      ),
    )
    .orderBy(desc(documents.updatedAt), desc(documents.id))
    .limit(limit);
  return rows.map((r) => r.id);
}

export async function findRecords(db: DbOrTx, reader: Reader, request: SuiteFindRequest): Promise<SuiteRecord[]> {
  const types = request.types ?? recordTypesOf("fennec");
  const wants = (type: string) => types.includes(type);
  const [found, documentIds] = await Promise.all([
    wants("company") || wants("contact") || wants("deal") ? searchRecords(db, request.q, { limit: request.limit, partners: false }) : null,
    wants("document") ? findDocumentIds(db, reader, request.q, request.limit) : [],
  ]);
  const byType: Record<string, string[]> = {
    company: found?.companies.map((c) => c.id) ?? [],
    contact: found?.people.map((p) => p.id) ?? [],
    deal: found?.deals.map((d) => d.id) ?? [],
    document: documentIds,
  };
  const queues = types.map((type) => (byType[type] ?? []).map((id) => ({ type, id })));
  const refs: Array<{ type: string; id: string }> = [];
  for (let i = 0; refs.length < request.limit && queues.some((q) => i < q.length); i++) {
    for (const queue of queues) if (i < queue.length && refs.length < request.limit) refs.push(queue[i]!);
  }
  const records = await describeRecords(db, reader, refs);
  const pins = await documentPins(db, refs.filter((r) => r.type === "document").map((r) => r.id));
  return records.map((r) => {
    const pin = r.ref.startsWith("document/") ? pins.get(r.ref.slice("document/".length)) : undefined;
    return pin ? { ...r, pin } : r;
  });
}
