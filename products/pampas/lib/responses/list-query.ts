import { gte, lt, type SQL } from "drizzle-orm";
import { responses } from "@/lib/db/schema";
import { responseFilterConditions, type ResponseFilter } from "./filter";
import { answerTextMatches } from "./search";

/** The list's own narrowing on top of a ResponseFilter: answer text, and submitted dates as yyyy-mm-dd, both ends inclusive. */
export interface ResponseListNarrow {
  q?: string;
  from?: string;
  to?: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The one query behind "the responses the Responses list shows": the list, its count and the CSV export all
 * build their WHERE from this, so what is on screen and what is exported cannot drift.
 */
// ponytail: days are UTC days; a per-viewer time zone needs the browser's offset in the URL.
export function responseListConditions(formId: string, opts: ResponseFilter, narrow: ResponseListNarrow): SQL[] {
  const conditions = responseFilterConditions(formId, opts);
  const matches = narrow.q ? answerTextMatches(narrow.q) : undefined;
  if (matches) conditions.push(matches);
  if (narrow.from) conditions.push(gte(responses.submittedAt, new Date(`${narrow.from}T00:00:00Z`)));
  if (narrow.to) conditions.push(lt(responses.submittedAt, new Date(new Date(`${narrow.to}T00:00:00Z`).getTime() + DAY_MS)));
  return conditions;
}
