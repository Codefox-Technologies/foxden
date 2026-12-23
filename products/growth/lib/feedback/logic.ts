import type { Band, ByAnswer, SurveyChoice, SurveyKind } from "@/lib/db/schema";
import { bandOf } from "./score";

/**
 * Pure and client-safe: every surface reads these two functions, so an answer reads the same words wherever it was
 * given. A thank-you by answer is words only (`holdsLink` refuses an address in one): the review button is shown to
 * everyone who answers or to no one, so it can never become review gating.
 */

export { bandOf };

/** Its words travel apart. */
export const OTHER_ID = "other";

export interface LogicSurvey {
  kind: SurveyKind;
  lowUpTo: number;
  highFrom: number;
  followUp: string;
  thanks: string;
  followUpBy: ByAnswer;
  thanksBy: ByAnswer;
  choices: readonly SurveyChoice[];
}

export interface LogicAnswer {
  score?: number | null;
  choices?: readonly string[];
}

const isScore = (kind: SurveyKind): kind is "recommend" | "rating" => kind === "recommend" || kind === "rating";
const own = (by: ByAnswer, key: string): string => (by[key] ?? "").trim();

/** In the survey's own order, Other last; ids the survey does not hold are left out. */
function inOrder(survey: Pick<LogicSurvey, "choices">, chosen: readonly string[]): string[] {
  const picked = new Set(chosen);
  const ids = survey.choices.map((c) => c.id).filter((id) => picked.has(id));
  return picked.has(OTHER_ID) ? [...ids, OTHER_ID] : ids;
}

export function followUpFor(survey: LogicSurvey, answer: LogicAnswer | null): string {
  if (isScore(survey.kind)) {
    if (typeof answer?.score !== "number") return survey.followUp;
    return own(survey.followUpBy, bandOf(answer.score, survey)) || survey.followUp;
  }
  if (survey.kind === "choice") {
    for (const id of inOrder(survey, answer?.choices ?? [])) {
      const words = own(survey.followUpBy, id);
      if (words) return words;
    }
  }
  return "";
}

export function thanksFor(survey: LogicSurvey, answer: LogicAnswer | null): string {
  if (isScore(survey.kind) && typeof answer?.score === "number") return own(survey.thanksBy, bandOf(answer.score, survey)) || survey.thanks;
  if (survey.kind === "choice") {
    for (const id of inOrder(survey, answer?.choices ?? [])) {
      const words = own(survey.thanksBy, id);
      if (words) return words;
    }
  }
  return survey.thanks;
}

export function followUpsByBand(survey: LogicSurvey): Record<Band, string> {
  const at = (band: Band) => own(survey.followUpBy, band) || survey.followUp;
  return { low: at("low"), middle: at("middle"), high: at("high") };
}

export function thanksByBand(survey: LogicSurvey): Record<Band, string> {
  const at = (band: Band) => own(survey.thanksBy, band) || survey.thanks;
  return { low: at("low"), middle: at("middle"), high: at("high") };
}
