import { savedViews } from "@/lib/db/schema";
import { readScope } from "@/lib/revenue/results";
import type { Period } from "./period";
import { readFilters } from "./query";
import type { WebsiteQuestion } from "./website";

/**
 * Saved views are retired. A shared link or a Results mail made with one keeps its filters locked, so this reads the
 * row it names and nothing else does.
 */

type ViewRow = typeof savedViews.$inferSelect;
const periodOf = (s: string): Period => {
  const [from, to] = s.split(":");
  return to ? { from: from!, to } : (s as Period);
};

export function viewQuestion(v: ViewRow): WebsiteQuestion {
  const filters = readFilters(v.filters);
  return { scope: readScope(v.scope === "site" ? v.siteId : v.scope), period: periodOf(v.period), compare: v.compare, filters: "error" in filters ? [] : filters };
}

/** A link or a mail that locks one that no longer reads shows nothing, never the whole site. */
export function viewReads(v: ViewRow): boolean {
  return !("error" in readFilters(v.filters));
}
