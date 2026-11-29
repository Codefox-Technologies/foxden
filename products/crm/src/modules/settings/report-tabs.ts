/**
 * Reports' detailed lists, one tab each, and which of them a team shows
 * (REP-11, Corwin): the setting `report_tabs_off`, changed from the
 * pencil on the tab strip and on Reports' home (and over set_setting). A fresh
 * install shows every tab; an instance that already ran hides Overview, Leads
 * and Meetings as it did before (migration 0160). A hidden tab's data and its
 * MCP tools are untouched. Pure and client-safe.
 */
export const REPORT_TABS = ["overview", "leads", "calls", "cycle", "meetings", "engagement"] as const;
export type ReportTab = (typeof REPORT_TABS)[number];

/** The tab bar's own words (messages/en.json reports.tabs), to accept a tab by its name too. */
const NAMES: Record<ReportTab, string> = { overview: "Overview", leads: "Leads", calls: "Calls", cycle: "Sales cycle", meetings: "Meetings", engagement: "Engagement" };
const loose = (text: string) => text.toLowerCase().replace(/[^a-z]/g, "");

/** "Meetings, overview" → ["meetings", "overview"]: a tab by its key or its name; blank is none. */
export function parseReportTabsOff(raw: unknown, refuse: (message: string) => never): ReportTab[] {
  const parts = Array.isArray(raw) ? raw.map(String) : String(raw ?? "").split(",");
  const off: ReportTab[] = [];
  for (const part of parts) {
    const typed = part.trim();
    if (!typed) continue;
    const tab = REPORT_TABS.find((t) => loose(t) === loose(typed) || loose(NAMES[t]) === loose(typed));
    if (!tab) refuse(`“${typed}” is not one of Reports' tabs. Tabs: ${REPORT_TABS.join(", ")}.`);
    if (!off.includes(tab)) off.push(tab);
  }
  return off;
}

/** The tabs the bar shows, in their order. */
export const shownReportTabs = (off: readonly string[]): ReportTab[] => REPORT_TABS.filter((t) => !off.includes(t));
