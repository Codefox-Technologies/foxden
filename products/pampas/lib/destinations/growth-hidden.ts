import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { destinations } from "@/lib/db/schema";

export const GROWTH_HIDDEN: Readonly<Record<"gk" | "gw", RegExp>> = { gk: /^[A-Za-z0-9]{22}$/, gw: /^[a-z0-9]{6,20}$/ };

/** The reserved keys of `params` that hold their shape. */
export function growthHiddenOf(params: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, re] of Object.entries(GROWTH_HIDDEN)) {
    const v = params[k];
    if (typeof v === "string" && re.test(v)) out[k] = v;
  }
  return out;
}

/**
 * The handle (`gk`) speaks for a person on the company's website for a day, so it travels only in the `growth_survey`
 * delivery's body. Every screen, export, tool and other destination must read the hidden values through this. A
 * form's own `gk` of another shape stays.
 */
export function withoutGrowthHandle<T extends Record<string, unknown>>(hidden: T): T {
  if (typeof hidden?.gk !== "string" || !GROWTH_HIDDEN.gk.test(hidden.gk)) return hidden;
  const { gk: _gk, ...rest } = hidden;
  return rest as T;
}

/** Whether a form is a longer Growth survey: an enabled `growth_survey` destination. */
export async function isGrowthSurveyForm(formId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: destinations.id })
    .from(destinations)
    .where(and(eq(destinations.formId, formId), eq(destinations.type, "growth_survey"), eq(destinations.enabled, true)))
    .limit(1);
  return Boolean(row);
}
