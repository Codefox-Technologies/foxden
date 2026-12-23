import { decidesReport, listReports, reportAsked } from "@/lib/results-reports/reports";
import { whenWords } from "@/lib/results-reports/schedule";
import { REPORT_SECTION_WORDS, type ReportSection } from "@/lib/results-reports/words";
import type { OutwardSource, WaitingItem } from "../types";

/**
 * Results mails that wait: one a tool set up while the hold is on, and a tool's widening of a live one, which keeps
 * sending what was released. A manager decides one with revenue or an outside address; anyone who can use Growth the
 * rest; an agent never does.
 */
export const resultsReportSource: OutwardSource = {
  kind: "results_report",
  async waiting(dbx, viewer) {
    const rows = await listReports(dbx, { waiting: true });
    return rows.map((v): WaitingItem => {
      const asked = reportAsked(v.report);
      const counts = { member: 0, address: 0, destination: 0 };
      for (const r of v.recipients) counts[r.kind]++;
      const where = [counts.member ? `${counts.member} ${counts.member === 1 ? "person" : "people"} here` : null, counts.address ? `${counts.address} outside ${counts.address === 1 ? "address" : "addresses"}` : null, counts.destination ? `${counts.destination} ${counts.destination === 1 ? "channel" : "channels"}` : null].filter(Boolean).join(", ");
      return {
        kind: "results_report",
        id: v.report.id,
        title: v.report.name,
        detail: `${asked.sections.map((s) => REPORT_SECTION_WORDS[s as ReportSection] ?? s).join(", ")}; ${whenWords(asked)}`,
        href: `/results/reports/mails/${v.report.id}`,
        asks: v.report.state === "waiting" ? "Start sending it" : "Send more on a live mail",
        askedBy: v.report.askedBy ? { id: v.report.askedBy, name: v.askedByName ?? "An agent", agent: v.askedByAgent } : null,
        askedAt: v.report.askedAt ?? v.report.createdAt,
        askedFor: null,
        note: v.report.askNote,
        where: where || "Nobody yet",
        decide: decidesReport(viewer, asked, v.recipients),
      };
    });
  },
};
