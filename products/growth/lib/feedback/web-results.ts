import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import type { surveys } from "@/lib/db/schema";
import { OTHER_ID } from "./logic";
import { bandWord, isScoreKind } from "./words";

/**
 * Never added to the email rounds: different people, asked differently. Months are UTC. Set aside answers are left
 * out of every figure and counted apart. Answers count answers, not people.
 */

type SurveyRow = typeof surveys.$inferSelect;

export type Where = "email" | "website" | "link";

export async function contactWebAnswers(dbx: DbOrTx, contactId: string, limit = 20): Promise<Array<{ id: string; surveyId: string; surveyName: string; via: "site" | "link"; score: number | null; scaleMax: number; band: "low" | "middle" | "high" | null; bandWord: string | null; chosen: string[]; comment: string; answeredAt: Date }>> {
  const rows = (await dbx.execute(sql`
    SELECT a.id, a.survey_id, a.via, a.score, a.band, a.choices, a.other_words, a.comment, a.answered_at, s.name, s.kind, s.scale_max, s.choices AS options, s.other_label
    FROM survey_web_answers a JOIN surveys s ON s.id = a.survey_id
    WHERE a.contact_id = ${contactId} AND a.set_aside_at IS NULL
    ORDER BY a.answered_at DESC, a.id DESC LIMIT ${limit}`)) as unknown as Array<Record<string, unknown>>;
  return rows.map((r) => {
    const kind = r.kind as SurveyRow["kind"];
    const band = (r.band as "low" | "middle" | "high" | null) ?? null;
    const labels = new Map([...((r.options as SurveyRow["choices"]) ?? []).map((c) => [c.id, c.label] as const), [OTHER_ID, (r.other_label as string) || "Other"] as const]);
    return {
      id: r.id as string,
      surveyId: r.survey_id as string,
      surveyName: r.name as string,
      via: r.via as "site" | "link",
      score: (r.score as number | null) ?? null,
      scaleMax: r.scale_max as number,
      band,
      bandWord: band && isScoreKind(kind) ? bandWord(kind, band) : null,
      chosen: ((r.choices as string[]) ?? []).map((id) => (id === OTHER_ID && r.other_words ? `${labels.get(id)}: ${r.other_words as string}` : (labels.get(id) ?? id))),
      comment: r.comment as string,
      answeredAt: new Date(r.answered_at as string),
    };
  });
}
