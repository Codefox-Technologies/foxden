import type { surveys } from "@/lib/db/schema";
import { nextOnLinkPage, thanksKey } from "./link-page";
import type { WebAnswerOutcome } from "./web-answers";

/**
 * A link that is off goes back to its address, which then draws the not-found page. Nothing in an address it sends
 * names anyone.
 */

type SurveyRow = typeof surveys.$inferSelect;

const go = (location: string): Response => new Response(null, { status: 303, headers: { location, "cache-control": "no-store", "referrer-policy": "no-referrer" } });

export function linkPageAnswer(key: string, survey: SurveyRow | null, outcome: WebAnswerOutcome | "closed", first: { score: number | null; choices: string[]; band: string | null } | null, second: boolean): Response {
  const base = `/q/${encodeURIComponent(key)}`;
  if (outcome === "closed" || outcome.state === "closed" || !survey) return go(base);
  if (outcome.state === "too_many") return go(`${base}?many=1`);
  if (outcome.state === "invalid") return go(`${base}?again=1`);
  if (second || !first) {
    const b = first ? thanksKey(survey, first) : null;
    return go(`${base}?done=1${b ? `&b=${b}` : ""}#thanks`);
  }
  return go(nextOnLinkPage(key, survey, { token: outcome.a, ...first }));
}
