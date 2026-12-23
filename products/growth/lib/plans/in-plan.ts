import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import type { PlanObjectKind } from "@/lib/db/schema";
import { addPlanItem } from "./items";
import { PLAN_REFUSE, type PlanNote } from "./words";

/**
 * A create screen's `?plan=<id>`: once the thing is made, it is added to the plan the screen was opened from. The
 * thing is made whatever the plan answers; when it could not join, the note is returned for the page the caller lands
 * on (`withPlanNote`).
 */
export async function addToPlan(planId: unknown, kind: PlanObjectKind, id: string): Promise<PlanNote | null> {
  if (typeof planId !== "string" || !planId) return null;
  try {
    const done = await addPlanItem(getDb(), await requireActionUser(), planId, kind, id);
    if (!isRefused(done)) return null;
    return done.error === PLAN_REFUSE.archived ? "archived" : done.error === PLAN_REFUSE.notYours ? "not_yours" : done.error === PLAN_REFUSE.notFound(planId) ? "not_found" : "failed";
  } catch (err) {
    console.error("plans: a thing made from a plan could not join it", err);
    return "failed";
  }
}

export function withPlanNote(href: string, note: PlanNote | null): string {
  return note ? `${href}${href.includes("?") ? "&" : "?"}plan_note=${note}` : href;
}
