import { and, desc, eq, exists, ilike, type SQL } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { answers as answersTable, formVersions, recipients, responses } from "@/lib/db/schema";
import type { ResponseListRow } from "./admin";
import { DEFAULT_RESPONSE_FILTER, responseFilterWhere, type ResponseFilter } from "./filter";

/** Hard cap on search hits (plan 9 ruling 7 — bounded, no index, no extension). */
export const SEARCH_LIMIT = 50;

const MIN_QUERY = 2;
const MAX_QUERY = 200;

/** `%`, `_` and `\` match literally — the query is a substring, never a pattern. */
function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * "Some answer of this response contains `q`", as one condition the
 * dashboard list adds to its own filters; undefined when q is outside 2–200
 * chars, so a stray letter narrows nothing.
 */
export function answerTextMatches(q: string): SQL | undefined {
  const term = q.trim();
  if (term.length < MIN_QUERY || term.length > MAX_QUERY) return undefined;
  return exists(db.select({ one: answersTable.id }).from(answersTable).where(and(
    eq(answersTable.responseId, responses.id),
    ilike(answersTable.text, `%${escapeLike(term)}%`),
  )));
}

/**
 * Ruling 7's bounded search: a trimmed q of 2–200 chars (else `[]`) as an
 * escaped ILIKE over `answers.text`, distinct responses newest-first, capped
 * at SEARCH_LIMIT, over the submitted set only, scoped to one form, narrowed
 * by `filter` as the list is (`DEFAULT_RESPONSE_FILTER`, the rows the list
 * shows unfiltered, when the caller passes none).
 */
export async function searchResponses(formId: string, q: string, filter: ResponseFilter = DEFAULT_RESPONSE_FILTER): Promise<ResponseListRow[]> {
  const matches = answerTextMatches(q);
  if (!matches) return [];
  const rows = await db
    .select({
      id: responses.id,
      status: responses.status,
      submittedAt: responses.submittedAt,
      testMode: responses.testMode,
      suspectedSpam: responses.suspectedSpam,
      spamReasons: responses.spamReasons,
      versionNumber: formVersions.number,
      verifiedEmail: responses.verifiedEmail,
      deletedAt: responses.deletedAt,
      recipientRowId: recipients.id,
      recipientRowEmail: recipients.email,
    })
    .from(responses)
    .innerJoin(formVersions, eq(formVersions.id, responses.versionId))
    .leftJoin(recipients, eq(recipients.id, responses.recipientId))
    .where(and(responseFilterWhere(formId, filter), matches))
    .orderBy(desc(responses.submittedAt), desc(responses.id))
    .limit(SEARCH_LIMIT);
  return rows.map(({ recipientRowId, recipientRowEmail, ...row }) => ({
    ...row,
    recipientEmail: recipientRowId === null ? null : recipientRowEmail ?? "recipient (purged)",
  }));
}
