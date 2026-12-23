import type { ReportChart } from "@/lib/db/schema/reports";

/** Client-safe. */

export const CHARTS: readonly ReportChart[] = ["none", "bars", "time", "stack"];
const TIME: readonly string[] = ["day", "week", "month"];

export function chartFits(chart: ReportChart, groupBy: readonly string[]): boolean {
  const time = TIME.includes(groupBy[0] ?? "");
  if (chart === "bars") return groupBy.length > 0 && !time;
  if (chart === "time") return time;
  if (chart === "stack") return groupBy.length === 2;
  return true;
}
