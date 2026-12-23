import { growthHiddenOf, isGrowthSurveyForm, withoutGrowthHandle } from "@/lib/destinations/growth-hidden";
import { withoutGrowthContext } from "@/lib/growth/context";
import type { ResponseMeta } from "@/lib/db/schema";

/**
 * The hidden values a form takes from its address beyond the ones its definition declares: keys a destination reserves
 * for itself. Merged under the declared ones.
 */
export async function reservedHidden(formId: string, params: Record<string, unknown>): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (await isGrowthSurveyForm(formId)) Object.assign(out, growthHiddenOf(params));
  return out;
}

/** A response's hidden values as a screen, export, tool or resume link may show them: a destination's own handle is not one. */
export function shownHidden<T extends Record<string, unknown>>(hidden: T): T {
  if (typeof hidden?.gk === "string") return withoutGrowthHandle(hidden);
  return hidden;
}

/** The response a destination is delivered: the hidden values as `shownHidden` has them, unless the destination is the one the handle is for. */
export function responseFor<R extends { hidden: Record<string, string>; meta: ResponseMeta }>(destinationType: string, response: R): R {
  // Growth's handle rides only to the longer Growth survey, and its showing context (`meta.growth`) only to the sign-up.
  if (destinationType === "growth_survey") return { ...response, meta: withoutGrowthContext(response.meta) };
  if (destinationType !== "growth") response = { ...response, meta: withoutGrowthContext(response.meta) };
  return { ...response, hidden: shownHidden(response.hidden) };
}
