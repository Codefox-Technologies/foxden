import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { LIMITS } from "@/lib/audience/words";
import { writeAudit } from "@/lib/audit/write";
import type { DbOrTx } from "@/lib/db/client";
import { contacts, pampasSurveyAnswers, surveys, type PampasAnswerValue, type PampasNotJoined, type PampasQuestion } from "@/lib/db/schema";

/**
 * A question kept as a field takes the newest joined answer's words, never an unjoined one's. Answers are shown as
 * words: an option's label, never its id.
 */

type SurveyRow = typeof surveys.$inferSelect;

export function valueWords(q: PampasQuestion | undefined, v: PampasAnswerValue): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (Array.isArray(v)) return v.map((id) => q?.options?.find((o) => o.id === id)?.label ?? id).join(", ");
  return String(v);
}

export async function pampasQuestions(dbx: DbOrTx, survey: SurveyRow): Promise<Array<PampasQuestion & { answered: number; keptAs: string | null }>> {
  const rows = (await dbx.execute(sql`
    SELECT a->>'key' AS key, count(*)::int AS n FROM pampas_survey_answers p, jsonb_array_elements(p.answers) a
    WHERE p.survey_id = ${survey.id} AND p.set_aside_at IS NULL AND a->'value' <> 'null'::jsonb GROUP BY 1`)) as unknown as Array<{ key: string; n: number }>;
  const by = new Map(rows.map((r) => [r.key, r.n]));
  return survey.pampasQuestions.map((q) => ({ ...q, answered: by.get(q.key) ?? 0, keptAs: survey.pampasQuestionFields[q.key] ?? null }));
}

export interface PampasAnswerRow {
  id: string;
  responseId: string;
  submittedAt: Date;
  via: "email" | "site" | "link" | "other";
  contactId: string | null;
  contactName: string | null;
  joinedHow: "email_link" | "remembered" | "proven_address" | "by_person" | null;
  notJoined: PampasNotJoined | null;
  why: string | null;
  answers: Array<{ key: string; label: string; words: string }>;
  setAside: { at: Date; byName: string | null; reason: string } | null;
}

export async function contactPampasAnswers(dbx: DbOrTx, contactId: string, limit = 20): Promise<Array<{ id: string; surveyId: string; surveyName: string; via: PampasAnswerRow["via"]; answeredAt: Date; said: string }>> {
  const rows = await dbx
    .select({ a: pampasSurveyAnswers, s: surveys })
    .from(pampasSurveyAnswers)
    .innerJoin(surveys, eq(surveys.id, pampasSurveyAnswers.surveyId))
    .where(and(eq(pampasSurveyAnswers.contactId, contactId), isNull(pampasSurveyAnswers.setAsideAt)))
    .orderBy(desc(pampasSurveyAnswers.submittedAt))
    .limit(limit);
  return rows.map(({ a, s }) => {
    const questions = new Map(s.pampasQuestions.map((q) => [q.key, q]));
    const said = a.answers
      .map((x) => ({ q: questions.get(x.key), w: valueWords(questions.get(x.key), x.value) }))
      .filter((x) => x.q && x.w)
      .slice(0, 3)
      .map((x) => `${x.q!.label}: ${x.w}`)
      .join(". ");
    return { id: a.id, surveyId: s.id, surveyName: s.name, via: a.via, answeredAt: a.submittedAt, said };
  });
}

export async function keepFieldsOf(tx: DbOrTx, s: SurveyRow, contactId: string, answers: Array<{ key: string; value: PampasAnswerValue }>): Promise<void> {
  for (const a of answers) if (s.pampasQuestionFields[a.key] && a.value !== null) await keepOn(tx, s, a.key, contactId, a.value);
}

async function keepOn(tx: DbOrTx, s: SurveyRow, questionKey: string, contactId: string, value: PampasAnswerValue): Promise<boolean> {
  const field = s.pampasQuestionFields[questionKey];
  const words = valueWords(s.pampasQuestions.find((q) => q.key === questionKey), value).slice(0, LIMITS.attributeValue);
  if (!field || !words) return false;
  const [c] = await tx.select({ attributes: contacts.attributes }).from(contacts).where(eq(contacts.id, contactId)).for("update").limit(1);
  if (!c || c.attributes[field] === words) return false;
  const attributes = { ...c.attributes, [field]: words };
  if (Object.keys(attributes).length > LIMITS.attributes) return false;
  await tx.update(contacts).set({ attributes, updatedAt: new Date() }).where(eq(contacts.id, contactId));
  await writeAudit(tx, { actor: { type: "system" }, action: "contact.field_from_survey", targetType: "contact", targetId: contactId, meta: { survey: s.id, field } });
  return true;
}
