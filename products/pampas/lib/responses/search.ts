import { and, desc, eq, exists, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { answers as answersTable, forms, formVersions, recipients, responses } from "@/lib/db/schema";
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

/** One response a search by a person found, and why: the address they proved, the invitation they answered, or what they wrote. */
export interface PersonResponseHit {
  id: string;
  formId: string;
  formName: string;
  submittedAt: Date | null;
  verifiedEmail: string | null;
  recipient: { name: string | null; email: string | null } | null;
  /** The answer that holds the words, when it was an answer that matched: its field's key and the text, clipped. */
  answer: { fieldKey: string; text: string } | null;
}

/** As much of a matching answer as a search row carries. */
const ANSWER_CLIP = 120;

/**
 * What a person filled in, in any form: responses whose verified address, whose invitation (the recipient's name or
 * address) or one of whose answers contains `q` (2 to 200 characters, else nothing), newest first, at most `limit`.
 * The rows are the ones every form's Responses list shows unfiltered, less test rows and suspected spam: submitted
 * or edited, never a draft, never a deleted one. Everybody who can use Pampas can open every form's responses, so
 * there is no clause for the viewer here: the caller's sign-in is the whole access check.
 */
// ponytail: an unindexed ILIKE over every answer, bounded by `limit` on the newest matches; a trigram index if a server's answers grow past what a scan reads in time.
export async function findResponsesByPerson(q: string, limit: number): Promise<PersonResponseHit[]> {
  const term = q.trim();
  if (term.length < MIN_QUERY || term.length > MAX_QUERY) return [];
  const like = `%${escapeLike(term)}%`;
  const matchingAnswer = (column: typeof answersTable.fieldKey | typeof answersTable.text) =>
    sql<string | null>`(select ${column} from ${answersTable} where ${answersTable.responseId} = ${responses.id} and ${answersTable.text} ilike ${like} order by ${answersTable.id} limit 1)`;
  const rows = await db
    .select({
      id: responses.id,
      formId: responses.formId,
      formName: forms.name,
      submittedAt: responses.submittedAt,
      verifiedEmail: responses.verifiedEmail,
      recipientId: recipients.id,
      recipientName: recipients.name,
      recipientEmail: recipients.email,
      answerKey: matchingAnswer(answersTable.fieldKey),
      answerText: matchingAnswer(answersTable.text),
    })
    .from(responses)
    .innerJoin(forms, eq(forms.id, responses.formId))
    .leftJoin(recipients, eq(recipients.id, responses.recipientId))
    .where(and(
      inArray(responses.status, ["submitted", "edited"]),
      isNull(responses.deletedAt),
      eq(responses.testMode, false),
      eq(responses.suspectedSpam, false),
      or(
        ilike(responses.verifiedEmail, like),
        ilike(recipients.email, like),
        ilike(recipients.name, like),
        exists(db.select({ one: answersTable.id }).from(answersTable).where(and(eq(answersTable.responseId, responses.id), ilike(answersTable.text, like)))),
      ),
    ))
    .orderBy(desc(responses.submittedAt), desc(responses.id))
    .limit(limit);
  return rows.map((row) => ({
    id: row.id,
    formId: row.formId,
    formName: row.formName,
    submittedAt: row.submittedAt,
    verifiedEmail: row.verifiedEmail,
    recipient: row.recipientId === null ? null : { name: row.recipientName, email: row.recipientEmail },
    answer: row.answerKey !== null && row.answerText !== null ? { fieldKey: row.answerKey, text: row.answerText.length > ANSWER_CLIP ? `${row.answerText.slice(0, ANSWER_CLIP - 3)}...` : row.answerText } : null,
  }));
}
