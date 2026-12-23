import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Chip } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Accordion, Pagination } from "@/packages/brand/react/Navigation";
import { Alert } from "@/packages/brand/react/Notice";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { archiveReportAction } from "@/components/reports/actions";
import { EditReport, NewReport } from "@/components/reports/ReportEditor";
import { ReportChartView } from "@/components/reports/Chart";
import { ReportFilters, ReportPeriod } from "@/components/reports/ReportControls";
import { ReportMenu } from "@/components/reports/ReportMenu";
import { ReportTable } from "@/components/reports/ReportTable";
import { PageBody, PageHead } from "@/components/shell/PageHead";
import { textParam } from "@codefox/shared/list/params.ts";
import { requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { exportRefusal } from "@/lib/reports/csv";
import { datasetOf } from "@/lib/reports/datasets";
import { answerQuestion, answerWords, type Answer, type ReportFilter } from "@/lib/reports/query";
import { reportMarks } from "@/lib/reports/marks";
import { mayChangeReport, openReport, periodOfText, questionOf } from "@/lib/reports/reports";
import { askedQuery, facetColumns, facetParam, filterWords, questionLine, savedPeriodWords, viewerAsks } from "@/lib/reports/view";
import { REPORT_LIMITS, REPORT_REFUSE, REPORT_WORDS, screenWords, valueWords } from "@/lib/reports/words";
import { daySpanWords } from "@/lib/time/words";
import "@/components/results/results.css";
import "@/components/reports/reports.css";

export const metadata: Metadata = { title: "Report" };
export const dynamic = "force-dynamic";

const COMPARES = [
  { value: "none", label: "No comparison" },
  { value: "previous", label: "The period before" },
  { value: "year", label: "A year before" },
];

/** The same answer as `get_report`. A managers-only dataset is refused in Results' own words. */
export default async function ReportPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const query = await searchParams;
  const db = getDb();
  if (id === "new") return <NewReport user={user} dataset={textParam(query.dataset) ?? ""} />;
  const r = await openReport(db, user, id);
  if ("error" in r) {
    if (r.error === REPORT_REFUSE.notFound(id)) notFound();
    return (
      <>
        <PageHead composition="record" back={{ href: "/results/reports", label: "Reports" }} title="Report" />
        <PageBody>
          <Alert tone="warning" title="Not yours to open">
            {screenWords(r.error)}
          </Alert>
        </PageBody>
      </>
    );
  }
  if (query.edit && r.state === "live" && mayChangeReport(user, r)) return <EditReport user={user} report={r} />;
  const d = datasetOf(r.dataset);
  if (!d) {
    return (
      <>
        <PageHead composition="record" back={{ href: "/results/reports", label: "Reports" }} title={r.name} />
        <PageBody>
          <Alert tone="info" title="This report cannot be answered">
            The figures it reads are no longer kept. Archive it, or make a new one.
          </Alert>
        </PageBody>
      </>
    );
  }
  const base = `/results/reports/${r.id}`;
  const over = viewerAsks(r, query);
  const asked = questionOf(r, over);
  const q = "error" in asked ? questionOf(r) : asked;
  if ("error" in q) {
    return (
      <>
        <PageHead composition="record" back={{ href: "/results/reports", label: "Reports" }} title={r.name} />
        <PageBody>
          <Alert tone="warning" title="This report cannot be answered">
            {screenWords(q.error)}
          </Alert>
        </PageBody>
      </>
    );
  }
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const after = one(query.after) || null;
  const trail = (one(query.trail) ?? "").split(",").filter((x, i, all) => x || i < all.length - 1);
  const at = Math.max(0, Number(one(query.at) ?? 0) || 0);
  // Answered on the rights of the person looking now (a managers-only column a viewer filters on included); a page
  // marker this report never gave answers its first page.
  const paged = await answerQuestion(db, q, { after, viewer: user });
  const answered = "error" in paged && paged.error === REPORT_REFUSE.cursor ? await answerQuestion(db, q, { viewer: user }) : paged;
  if ("error" in answered) {
    return (
      <>
        <PageHead composition="record" back={{ href: "/results/reports", label: "Reports" }} title={r.name} />
        <PageBody>
          <Alert tone="warning" title="Not yours to open">
            {screenWords(answered.error)}
          </Alert>
        </PageBody>
      </>
    );
  }
  const a: Answer = answered;
  const marks = r.chart === "time" ? await reportMarks(db, q, a, user) : [];
  const mine = mayChangeReport(user, r);

  const keepWithout = (...drop: string[]) => askedQuery(Object.fromEntries(Object.entries(query).filter(([k]) => !drop.includes(k)))).replace(/^\?/, "&");
  const periodValue = over.from && over.to ? `${over.from}:${over.to}` : (over.period ?? (typeof periodOfText(r.period) === "object" ? r.period : periodOfText(r.period) === "viewer" ? "30d" : r.period));
  const saved = periodOfText(r.period);
  const ownPeriod = typeof saved === "object" ? { value: r.period, label: daySpanWords(saved.from, saved.to) } : null;
  const facets = r.viewersMayFilter ? facetColumns(d) : [];
  const facetValues = Object.fromEntries(facets.flatMap((c) => q.filters.filter((f) => f.column === c.id && f.op === "is" && f.values.length === 1).map((f) => [facetParam(c.id), f.values[0]!])));
  const kept = (q.filters as ReportFilter[]).filter((f) => !(facets.some((c) => c.id === f.column) && f.op === "is" && f.values.length === 1));
  const facetKeep = Object.entries(query).flatMap(([k, v]) => (k.startsWith("f_") || k === "fx" || k === "after" || k === "at" || k === "trail" ? [] : ([] as string[]).concat(v ?? []).map((x) => [k, x] as const)));
  const exportHref = `/api/reports/${r.id}/export${askedQuery(query)}`;
  const refused = exportRefusal(user, q);
  const holds = [
    q.groupBy.length ? `Its ${a.rows.length.toLocaleString("en-GB")} groups${a.other.length ? ", the Other row" : ""} and the totals row.` : `Every row, at most ${REPORT_LIMITS.read.toLocaleString("en-GB")}, then its count.`,
    questionLine(r.name, q, a.range),
    "Cells that start like a formula are written so a spreadsheet does not run them.",
    "The export is recorded in the activity log with its number of rows.",
  ];
  const nextHref = a.next ? `${base}${askedQuery(query, { after: a.next, trail: [...trail, after ?? ""].join(","), at: String(at + a.rows.length) })}` : null;
  const prevHref = after ? `${base}${askedQuery(query, { after: trail.at(-1) || null, trail: trail.slice(0, -1).join(",") || null, at: String(Math.max(0, at - q.limit)) })}` : null;
  const listed = q.groupBy.length === 0;
  const total = listed ? Number(a.totals[0]?.cells[0] ?? 0) : null;
  const empty = listed ? total === 0 : a.rows.length === 0;

  const table = (
    <ReportTable
      answer={a}
      caption={r.name}
      footer={nextHref || prevHref ? <Pagination from={a.rows.length ? at + 1 : 0} to={at + a.rows.length} prevHref={prevHref} nextHref={nextHref} /> : undefined}
    />
  );

  return (
    <>
      <PageHead
        composition="record"
        back={{ href: "/results/reports", label: "Reports" }}
        title={r.name}
        description={
          r.ownerId === null ? (
            (r.description ?? undefined)
          ) : (
            <span className="growth-actions">
              <Chip tone="quiet">Yours alone</Chip>
              {r.description ? <span>{r.description}</span> : null}
            </span>
          )
        }
        actions={
          <ReportMenu
            name={r.name}
            editHref={mine && r.state === "live" ? `${base}?edit=1` : null}
            archive={mine && r.state === "live" ? archiveReportAction.bind(null, r.id) : null}
            exportFile={{ href: exportHref, holds, refused }}
          />
        }
      />
      <PageBody>
        <div className="growth-report">
          {r.state === "archived" ? <Alert tone="info" title="Archived">{REPORT_REFUSE.archived}</Alert> : null}
          {"error" in asked ? <Alert tone="warning" title="Its own question is shown">{screenWords(asked.error)}</Alert> : null}
          {r.filtersDroppedAt ? <Alert tone="info" title="A filter was taken off">{REPORT_WORDS.filterErased}</Alert> : null}
          <div className="growth-report-head">
            <ReportPeriod base={base} value={periodValue} keep={keepWithout("period", "from", "to", "after", "at", "trail")} own={ownPeriod} />
            <SegmentedLinks label="Compare with" size="sm" value={q.compare} href={(c) => `${base}${askedQuery(query, { compare: c })}`} options={COMPARES} />
            {facets.length ? (
              <ReportFilters
                action={base}
                facets={facets.map((c) => ({ name: facetParam(c.id), label: c.label, options: (c.values ?? []).map((v) => ({ value: v, label: valueWords(c.id, v) })) }))}
                value={facetValues}
                keep={facetKeep}
              />
            ) : null}
            {kept.map((f, i) => (
              <Chip key={i} tone="quiet">
                {filterWords(d, f, { onScreen: true })}
              </Chip>
            ))}
          </div>
          <p className="growth-results-muted">{`${savedPeriodWords(r)}. Showing ${daySpanWords(a.range.from, a.range.to)}${a.compareRange ? `, against ${daySpanWords(a.compareRange.from, a.compareRange.to)}` : ""}.${r.viewersMayFilter ? "" : " Its filters are locked by its maker."}${d.id === "revenue" ? ` ${REPORT_WORDS.utcRevenue}` : ""}`}</p>
          {empty ? (
            <EmptyState title="Nothing here yet" hint={REPORT_WORDS.empty} />
          ) : (
            <>
              {r.chart !== "none" ? (
                <section className="growth-report-chart" aria-label="Chart">
                  <ReportChartView chart={r.chart} answer={a} groupBy={q.groupBy} label={r.name} marks={marks} />
                </section>
              ) : null}
              {(r.chart === "bars" || r.chart === "stack") && !a.compareRange ? (
                <Accordion flush items={[{ value: "figures", title: "Every figure, with the total", content: table }]} />
              ) : (
                table
              )}
              <p className="growth-results-muted">{[...(listed ? [`${total!.toLocaleString("en-GB")} rows in all.`] : []), ...answerWords(a)].join(" ")}</p>
            </>
          )}
        </div>
      </PageBody>
    </>
  );
}
