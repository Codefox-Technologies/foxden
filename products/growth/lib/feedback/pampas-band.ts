import type { Band, PampasAnswerValue, PampasQuestion } from "@/lib/db/schema";
import { bandOf } from "./score";
import { ratingBands, surveyDefaults } from "./words";

/**
 * Its first scale question (in the form's order) is its score. A 0 to 10 scale is read as the recommend kind; any
 * other as a rating of as many steps, whatever number it starts from. Without one, or with it left unanswered, there
 * is no score.
 */

/** One Pampas sent with no ends has the ends Pampas draws it with. */
function scaleOf(q: PampasQuestion): { min: number; max: number } | null {
  if (q.type === "rating") return q.scale ?? { min: 1, max: 5 };
  if (q.type === "opinion_scale") return q.scale ?? { min: 0, max: 10 };
  return null;
}

const scaleQuestion = (questions: readonly PampasQuestion[]) => questions.find((q) => scaleOf(q) !== null);
const isRecommend = (s: { min: number; max: number }) => s.min === 0 && s.max === 10;

/** Which kind's words say its bands ("Promoter", or "Scored high"), or null for a survey with no scale question. */
export function pampasBandKind(questions: readonly PampasQuestion[]): "recommend" | "rating" | null {
  const q = scaleQuestion(questions);
  return q ? (isRecommend(scaleOf(q)!) ? "recommend" : "rating") : null;
}

/** An answer's score and band, or null when it has none. */
export function pampasBand(questions: readonly PampasQuestion[], answers: ReadonlyArray<{ key: string; value: PampasAnswerValue }>): { score: number; band: Band } | null {
  const q = scaleQuestion(questions);
  if (!q) return null;
  const { min, max } = scaleOf(q)!;
  const score = answers.find((a) => a.key === q.key)?.value;
  if (typeof score !== "number" || !Number.isInteger(score) || min >= max || score < min || score > max) return null;
  if (isRecommend({ min, max })) return { score, band: bandOf(score, surveyDefaults("recommend", "")) };
  return { score, band: bandOf(score - min + 1, ratingBands(max - min + 1)) };
}
