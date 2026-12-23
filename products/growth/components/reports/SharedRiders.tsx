import type { ShareRiders, SharedReport } from "@/lib/results-share/riders";
import { ReportChartView } from "./Chart";
import { ReportTable } from "./ReportTable";
import "./reports.css";

/**
 * Nothing here links into the app, names a person or carries an id: `lib/results-share/riders.ts` gives
 * only names, labels and cells.
 */
export function SharedRiders({ riders, Part }: { riders: ShareRiders; Part: (p: { id: string; title: string; note?: string; children: React.ReactNode }) => React.ReactNode }) {
  if (!riders.reports.length && !riders.notes.length) return null;
  return (
    <>
      {riders.reports.map((r, i) => (
        <Part key={`r${i}`} id={`report-${i}`} title={r.name} note={`The top ${Math.min(r.answer.rows.length, 20)}`}>
          <SharedReportBody report={r} />
        </Part>
      ))}
      {riders.notes.map((n, i) => (
        <p key={`n${i}`} className="growth-muted">
          {n}
        </p>
      ))}
    </>
  );
}

function SharedReportBody({ report }: { report: SharedReport }) {
  return (
    <div className="growth-board-report">
      {report.chart !== "none" ? <ReportChartView chart={report.chart} answer={report.answer} groupBy={report.groupBy} label={report.name} /> : null}
      <ReportTable answer={report.answer} caption={report.name} />
      {report.words.map((w) => (
        <p key={w} className="growth-muted">
          {w}
        </p>
      ))}
    </div>
  );
}
