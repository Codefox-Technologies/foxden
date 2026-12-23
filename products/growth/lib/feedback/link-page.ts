import { and, eq, isNotNull, isNull, ne } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { surveyWebAnswers, surveys } from "@/lib/db/schema";
import { followUpFor, OTHER_ID, thanksByBand, thanksFor } from "./logic";
import { readWebAnswerToken } from "./web-answers";

/**
 * Null (the not-found page) for a link that is off, archived, a Pampas survey, or a key nobody has. Nothing in the
 * address names anyone.
 */

type SurveyRow = typeof surveys.$inferSelect;

export type LinkPage =
  | { state: "question"; survey: SurveyRow; options: Array<{ value: string; label: string }> }
  | { state: "follow-up"; survey: SurveyRow; followUp: string; token: string; band: string | null }
  | { state: "thanks"; survey: SurveyRow; thanks: string };

const KEY = /^[a-z0-9]{6,20}$/;

export async function liveLinkSurvey(dbx: DbOrTx, key: string): Promise<SurveyRow | null> {
  if (!KEY.test(key)) return null;
  const [row] = await dbx
    .select()
    .from(surveys)
    .where(and(eq(surveys.linkKey, key), isNotNull(surveys.linkOnAt), isNull(surveys.archivedAt), ne(surveys.kind, "pampas")))
    .limit(1);
  return row ?? null;
}

export function nextOnLinkPage(key: string, survey: SurveyRow, answer: { token: string; score: number | null; choices: string[]; band: string | null }): string {
  const base = `/q/${encodeURIComponent(key)}`;
  const follow = survey.kind === "words" ? "" : followUpFor(survey, { score: answer.score ?? undefined, choices: answer.choices });
  if (follow) return `${base}?a=${encodeURIComponent(answer.token)}`;
  return `${base}?done=1${thanksKey(survey, answer) ? `&b=${thanksKey(survey, answer)}` : ""}#thanks`;
}

export function thanksKey(survey: SurveyRow, answer: { band: string | null; choices: string[] }): string | null {
  if (answer.band) return answer.band;
  if (survey.kind === "choice") return [...survey.choices.map((c) => c.id), OTHER_ID].find((id) => answer.choices.includes(id) && survey.thanksBy[id]) ?? null;
  return null;
}

export async function linkPageState(dbx: DbOrTx, key: string, q: { a: string | null; done: boolean; band: string | null }): Promise<LinkPage | null> {
  const survey = await liveLinkSurvey(dbx, key);
  if (!survey) return null;
  const thanksOf = (b: string | null) => {
    if (b === "low" || b === "middle" || b === "high") return thanksByBand(survey)[b];
    if (b && survey.kind === "choice") return thanksFor(survey, { choices: [b] });
    return survey.thanks;
  };
  if (q.done) return { state: "thanks", survey, thanks: thanksOf(q.band) };
  if (q.a) {
    const id = readWebAnswerToken(q.a);
    const [row] = id ? await dbx.select().from(surveyWebAnswers).where(and(eq(surveyWebAnswers.id, id), eq(surveyWebAnswers.surveyId, survey.id))).limit(1) : [];
    if (row) {
      const band = thanksKey(survey, row);
      const follow = survey.kind === "words" ? "" : followUpFor(survey, { score: row.score ?? undefined, choices: row.choices });
      if (!follow || row.wordsAt) return { state: "thanks", survey, thanks: thanksOf(band) };
      return { state: "follow-up", survey, followUp: follow, token: q.a, band };
    }
  }
  const options = survey.kind === "choice" ? [...survey.choices.map((c) => ({ value: c.id, label: c.label })), ...(survey.otherLabel ? [{ value: OTHER_ID, label: survey.otherLabel }] : [])] : [];
  return { state: "question", survey, options };
}
