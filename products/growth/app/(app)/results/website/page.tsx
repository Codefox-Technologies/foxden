import type { Metadata } from "next";
import NextLink from "next/link";
import { inArray } from "drizzle-orm";
import { dayWords, daySpanWords } from "@/lib/time/words";
import { textParam } from "@codefox/shared/list/params.ts";
import { buttonClass } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { SectionHead } from "@/packages/brand/react/Frame";
import { ESTIMATE_WORDS, percent, SOME_VIEWS_ONLY, visitLength } from "@/lib/analytics/words";
import { countryFileState } from "@/lib/analytics/geo-update";
import { ActionsSection } from "@/components/analytics/goals/ActionsSection";
import { CountriesCard } from "@/components/analytics/CountriesCard";
import { addResultsNoteAction, removeResultsNoteAction } from "@/components/analytics/actions";
import { RightNowCard } from "@/components/analytics/website/RightNowCard";
import { VisitsChart } from "@/components/analytics/website/VisitsChart";
import { WebsiteFilters, WebsiteRange, WebsiteSitePicker } from "@/components/analytics/website/WebsiteControls";
import { WebsiteNotes } from "@/components/analytics/website/WebsiteNotes";
import { createShareAction } from "@/components/analytics/share/actions";
import { ShareDialog } from "@/components/analytics/share/ShareDialog";
import { newShareDefaults, shareChoices } from "@/lib/results-share/choices";
import { Figure, FiguresBand } from "@/packages/brand/react/Figures";
import { FluidBarList, FluidDelta } from "@/packages/brand/react/FluidCharts";
import { Icon } from "@/packages/brand/react/icons";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Alert } from "@/packages/brand/react/Notice";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { InLink } from "@/components/results/revenue/InLink";
import { PageBody, PageHead } from "@/components/shell/PageHead";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { trackedSites } from "@/lib/db/schema";
import { countryName } from "@/lib/analytics/geo";
import { marksBetween } from "@/lib/analytics/notes";
import { daysOf, periodWords, type Period } from "@/lib/analytics/period";
import { FACET_WORDS, filterParam, filtersFromParams, type Card, type Facet, type Filter } from "@/lib/analytics/query";
import { rightNow } from "@/lib/analytics/right-now";
import { readWebsiteQuestion, websiteAnswer, websiteBreakdown, type Breakdown, type BreakdownRow } from "@/lib/analytics/website";
import { REGION_NAMES } from "@/lib/revenue/regions";
import { readScope } from "@/lib/revenue/results";
import { ON_YOUR_SITE_WORDS, WEBSITE_COPY } from "@/lib/revenue/words";
import { HEAD } from "@/lib/brand/head";
import "@/components/results/results.css";
import "@/components/results/revenue/revenue.css";
import "@/components/analytics/website/website.css";

export const metadata: Metadata = { title: "Website" };
export const dynamic = "force-dynamic";

const n = (v: number) => v.toLocaleString("en-GB");
/** A whole percentage, or null with nothing to compare. */
const change = (now: number, before: number | undefined) => (before === undefined || before === 0 ? null : Math.round(((now - before) / before) * 100));

const PERIOD_LINKS = [
  { value: "today", label: "Today" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
  { value: "12m", label: "12 months" },
] as const;
const TAGS: ReadonlyArray<{ value: Breakdown; label: string }> = [
  { value: "channel", label: "Channel" },
  { value: "source", label: "Source" },
  { value: "medium", label: "Medium" },
  { value: "campaign", label: "Campaign" },
  { value: "content", label: "Content" },
  { value: "term", label: "Term" },
  { value: "referrer", label: "Referring site" },
];
const PAGE_TABS = [
  { value: "all", label: "All pages" },
  { value: "entry", label: "Entry pages" },
  { value: "exit", label: "Exit pages" },
] as const;
const FILTER_FACETS: ReadonlyArray<{ facet: Facet; by: Breakdown }> = [
  { facet: "page", by: "page" },
  { facet: "entry", by: "entry" },
  { facet: "channel", by: "channel" },
  { facet: "source", by: "source" },
  { facet: "campaign", by: "campaign" },
  { facet: "event", by: "event" },
  { facet: "device", by: "device" },
  { facet: "browser", by: "browser" },
  { facet: "os", by: "os" },
  { facet: "country", by: "country" },
];
const DEVICE_WORDS: Readonly<Record<string, string>> = { desktop: "Computer", phone: "Phone", tablet: "Tablet", other: "Other" };
/** The breakdown keeps the lower-case word it read. */
const SOFTWARE_NAMES: Readonly<Record<string, string>> = { edge: "Edge", chrome: "Chrome", safari: "Safari", firefox: "Firefox", opera: "Opera", samsung: "Samsung Internet", macos: "macOS", windows: "Windows", ios: "iOS", ipados: "iPadOS", android: "Android", linux: "Linux", chromeos: "ChromeOS", other: "Other" };
const softwareName = (name: string) => SOFTWARE_NAMES[name] ?? name;

export default async function WebsitePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const query = await searchParams;
  const db = getDb();
  const scope = readScope(textParam(query.site));
  // The page's own (`f_<facet>`, one value each) and an address's full ones (`filter`, repeated).
  const listed = ([] as string[]).concat(query.filter ?? []);
  const fromMenu: Filter[] = FILTER_FACETS.flatMap(({ facet }) => {
    const v = textParam(query[`f_${facet}`]);
    return v ? [{ facet, op: "is" as const, values: [v] }] : [];
  });
  const filters = [...filtersFromParams(listed), ...fromMenu];
  const asked = readWebsiteQuestion(scope, { period: textParam(query.period) ?? textParam(query.days), from: textParam(query.from), to: textParam(query.to), compare: textParam(query.compare), filters });
  const q = "error" in asked ? { scope, period: "30d" as Period, compare: "none" as const, filters: [] } : asked;
  const [a, countryFile, shareOptions] = await Promise.all([websiteAnswer(db, q), countryFileState(db), shareChoices(db, user)]);
  const r = a.base;
  const value = scope.kind === "site" ? scope.siteId : scope.kind;
  const siteId = scope.kind === "site" ? scope.siteId : null;
  const tag = (TAGS.find((t) => t.value === textParam(query.by))?.value ?? "channel") as Breakdown;
  const pagesTab = (PAGE_TABS.find((t) => t.value === textParam(query.pages))?.value ?? "all") as "all" | "entry" | "exit";
  const href = (over: { site?: string; period?: Period | null; compare?: string; filters?: readonly Filter[]; by?: string; pages?: string; all?: boolean } = {}) => {
    const p = new URLSearchParams({ site: over.site ?? value });
    const per = over.period === undefined ? q.period : over.period;
    if (per && typeof per === "object") {
      p.set("from", per.from);
      p.set("to", per.to);
    } else if (per) p.set("period", per);
    const cmp = over.compare ?? q.compare;
    if (cmp !== "none") p.set("compare", cmp);
    for (const f of over.filters ?? q.filters) p.append("filter", filterParam(f));
    if ((over.by ?? tag) !== "channel") p.set("by", over.by ?? tag);
    if ((over.pages ?? pagesTab) !== "all") p.set("pages", over.pages ?? pagesTab);
    if (over.all) p.set("all", "1");
    return `/results/website?${p}`;
  };
  const manager = canManage(user) && user.kind !== "agent";
  const picker = [{ value: "all", label: "All sites" }, ...r.sites.map((s) => ({ value: s.id, label: s.name })), { value: "growth", label: `${HEAD.place} pages` }];
  const noSite = r.sites.length === 0 && scope.kind !== "growth";
  const axisDays = r.byDay.map((d) => dayWords(d.day, { axis: true }));
  const dayWord = Object.fromEntries(daysOf(a.range).map((d, i) => [d, axisDays[i] ?? d]));
  const estimate = r.estimate !== "none";
  const band = a.filtered ?? { visitors: r.band.visitors, visits: r.band.visits, bounces: r.band.bounces, seconds: r.band.visitSeconds, pages: r.band.visitPages, pageViews: r.band.pageViews };
  const ids = siteId ? [siteId] : r.sites.map((s) => s.id);
  const live = scope.kind !== "growth" && !noSite;
  const collecting = ids.length ? (await db.select({ events: trackedSites.collectEvents, auto: trackedSites.collectAuto }).from(trackedSites).where(inArray(trackedSites.id, ids))).some((s) => s.events || s.auto.length > 0) : false;
  const [tagRows, pageRows, deviceRows, browserRows, osRows, marks, facetRows] = live
    ? await Promise.all([
        // Each breakdown takes the answer's base, so the page reads the period's counts once.
        websiteBreakdown(db, q, tag, 12, undefined, r),
        websiteBreakdown(db, q, pagesTab === "all" ? "page" : pagesTab, query.all === "1" ? 200 : 20, undefined, r),
        websiteBreakdown(db, q, "device", 10, undefined, r),
        websiteBreakdown(db, q, "browser", 7, undefined, r),
        websiteBreakdown(db, q, "os", 7, undefined, r),
        marksBetween(db, a.range, siteId, user),
        Promise.all(FILTER_FACETS.map((f) => websiteBreakdown(db, { ...q, filters: [] }, f.by, 30, undefined, r))),
      ])
    : [null, null, null, null, null, await marksBetween(db, a.range, siteId, user), null];
  const now = siteId ? rightNow(siteId) : null;
  const viewsOnlySite = siteId ? Boolean(r.sites.find((s) => s.id === siteId)?.viewsOnly) : false;
  const facets = facetRows
    ? FILTER_FACETS.map((f, i) => ({
        name: `f_${f.facet}`,
        label: FACET_WORDS[f.facet],
        options: facetRows[i]!.rows.filter((row) => row.name && row.name !== "(none)").map((row) => ({ value: row.name, label: f.facet === "country" ? countryName(row.name) : f.facet === "device" ? (DEVICE_WORDS[row.name] ?? row.name) : row.name })),
      })).filter((f) => f.options.length)
    : [];
  // A filter the menu can show (its facet, is, one value) is the menu's; any other rides in the menu's form
  // unchanged.
  const offered = new Set(FILTER_FACETS.map((f) => f.facet));
  const byMenu = new Map<Facet, Filter>();
  for (const f of q.filters) if (offered.has(f.facet) && f.op === "is" && f.values.length === 1 && !byMenu.has(f.facet)) byMenu.set(f.facet, f);
  const menuValue = Object.fromEntries([...byMenu.values()].map((f) => [`f_${f.facet}`, f.values[0]!]));
  const others = q.filters.filter((f) => byMenu.get(f.facet) !== f);
  const keepForMenu = new URLSearchParams(href({ filters: others }).split("?")[1]);
  const withoutPeriod = new URLSearchParams(href({ period: null }).split("?")[1]).toString();
  const muted = (card: Card) => a.reach[card] ?? null;
  const today = new Date().toISOString().slice(0, 10);
  const chartMarks = marks.flatMap((m) => {
    const i = daysOf(a.range).indexOf(m.day);
    return i < 0 ? [] : [{ at: i + 0.5, label: m.label, kind: m.kind }];
  });
  const periodLabel = periodWords(q.period);
  return (
    <>
      <PageHead
        title="Website"
        description="Who visits your website, from where, and which pages they read."
        actions={
          noSite ? undefined : (
            <>
              <a className={buttonClass({ variant: "secondary" })} href={`/results/website/export?all=1&${href().split("?")[1]}`}>
                <Icon name="download" /> Export
              </a>
              <ShareDialog
                make={createShareAction}
                defaults={newShareDefaults("Website", ["traffic", "pages", "places"], { site: siteId })}
                {...shareOptions}
              />
            </>
          )
        }
      />
      <PageBody>
        {"error" in asked ? (
          <Alert tone="warning" title="That question could not be read">
            {`${asked.error} The last 30 days are shown.`}
          </Alert>
        ) : null}
        {noSite ? (
          <EmptyState
            title="No website yet"
            hint={manager ? WEBSITE_COPY.emptyManager : WEBSITE_COPY.emptyMember}
            action={
              manager ? (
                <NextLink className={buttonClass({ variant: "primary" })} href="/sites">
                  Go to On your site
                </NextLink>
              ) : undefined
            }
          />
        ) : (
          <>
            <ToolbarBand label="The question" className="growth-web-band">
              {r.sites.length ? <WebsiteSitePicker options={picker} value={value} keep={`&${new URLSearchParams([...new URLSearchParams(href().split("?")[1])].filter(([k]) => k !== "site")).toString()}`} /> : null}
              <SegmentedLinks label="Period" size="sm" value={typeof q.period === "string" ? q.period : ""} href={(p) => href({ period: p as Period })} options={PERIOD_LINKS.map((p) => ({ ...p }))} />
              <WebsiteRange from={a.range.from} to={a.range.to} today={today} keep={`&${withoutPeriod}`} chosen={typeof q.period === "object"} />
              <SegmentedLinks
                label="Compare"
                size="sm"
                value={q.compare}
                href={(c) => href({ compare: c })}
                options={[
                  { value: "none", label: "No comparison" },
                  { value: "previous", label: "Period before" },
                  { value: "year", label: "Year before" },
                ]}
              />
              {facets.length ? <WebsiteFilters facets={facets} value={menuValue} keep={[...keepForMenu]} /> : null}
              {q.filters.length ? <InLink href={href({ filters: [] })}>Clear the filters</InLink> : null}
            </ToolbarBand>
            <p className="growth-results-muted">{`${typeof q.period === "object" ? periodLabel : `${periodLabel}: ${daySpanWords(a.range.from, a.range.to)}`}${a.compared ? `, compared with ${daySpanWords(a.compared.from, a.compared.to)}` : ""}.`}</p>
            {estimate ? (
              <FiguresBand label="The website at a glance" pairs bare>
                <Figure name="Visitors" value={n(band.visitors)} detail={a.before ? <FluidDelta value={change(band.visitors, a.before.visitors)} suffix="%" /> : "Told apart within a day"} />
                <Figure
                  name="Visits"
                  value={n(band.visits)}
                  detail={
                    <>
                      {a.before ? <FluidDelta value={change(band.visits, a.before.visits)} suffix="%" /> : null}
                      {band.visits ? ` ${(band.pages / band.visits).toLocaleString("en-GB", { maximumFractionDigits: 1 })} pages and ${visitLength(band.seconds / band.visits)} each` : null}
                    </>
                  }
                />
                {a.filtered || r.band.per100 === null ? (
                  <Figure name="Page views" value={n(band.pageViews)} detail={a.filtered ? "Of these visits" : a.before ? <FluidDelta value={change(band.pageViews, a.before.pageViews)} suffix="%" /> : undefined} />
                ) : (
                  <Figure name="Sign-ups" value={n(r.band.signups)} detail={`${r.band.per100.toLocaleString("en-GB")} per 100 visits`} />
                )}
                <Figure name="Bounce rate" value={percent(band.bounces, band.visits)} detail="Visits of one page and no action" />
              </FiguresBand>
            ) : (
              <FiguresBand label="The website at a glance" pairs bare>
                <Figure name="Visits" value={n(band.visits)} detail={a.before ? <FluidDelta value={change(band.visits, a.before.visits)} suffix="%" /> : "Arrivals from elsewhere"} />
                <Figure name="Page views" value={n(band.pageViews)} detail={a.before ? <FluidDelta value={change(band.pageViews, a.before.pageViews)} suffix="%" /> : undefined} />
                <Figure name="Sign-ups" value={n(r.band.signups)} detail={r.band.per100 === null ? undefined : `${r.band.per100.toLocaleString("en-GB")} per 100 visits`} />
              </FiguresBand>
            )}
            {muted("band") ? <p className="growth-results-muted">{muted("band")}</p> : null}
            {r.health ? (
              r.health.quiet ? (
                <Alert
                  tone="warning"
                  title={r.health.lastHeardAt ? `Nothing heard from ${r.health.host} since ${dayWords(r.health.lastHeardAt.toISOString())}` : `Nothing heard from ${r.health.host} yet`}
                  action={<InLink href={`/settings/tracking/${r.health.site}#working`}>Check it is working</InLink>}
                >
                  {ON_YOUR_SITE_WORDS.quiet(r.health.missing)}
                </Alert>
              ) : r.health.lastHeardAt ? (
                <p className="growth-results-muted">
                  Last heard from {r.health.host} <LocalTime at={r.health.lastHeardAt.toISOString()} format="relative" />. <InLink href={`/settings/tracking/${r.health.site}#working`}>Check it is working</InLink>
                </p>
              ) : null
            ) : null}
            <div className={now ? "growth-web-chart-row" : undefined}>
              <section className="growth-web-section" aria-labelledby="web-days">
                <SectionHead id="web-days" title="Visits by day" aside="Days run midnight to midnight UTC" />
                <VisitsChart label="Visits and sign-ups by day" days={axisDays} visits={a.byDay.map((d) => d.visits)} signups={a.filtered ? null : a.byDay.map((d) => d.signups)} before={a.beforeByDay} marks={chartMarks} />
                <WebsiteNotes
                  marks={marks.map((m) => ({ ...m, mine: m.kind === "note" && (manager || m.by === user.id) }))}
                  dayWords={dayWord}
                  today={a.range.to}
                  add={addResultsNoteAction.bind(null, siteId)}
                  remove={removeResultsNoteAction}
                />
              </section>
              {now ? <RightNowCard now={now} viewsOnly={viewsOnlySite} /> : null}
            </div>
            <div className="growth-web-pair">
              <section className="growth-web-section" aria-labelledby="web-from">
                <SectionHead id="web-from" title="Where visits came from" />
                {live ? <SegmentedLinks label="Break down by" size="sm" value={tag} href={(t) => href({ by: t })} options={TAGS.map((t) => ({ ...t }))} /> : null}
                {muted("sources") ? <p className="growth-results-muted">{muted("sources")}</p> : null}
                {tagRows ? (
                  <FluidBarList share emptyLabel="No visit in this period." rows={tagRows.rows.map((row) => ({ label: row.name, value: row.visits, valueLabel: `${n(row.visits)} ${row.visits === 1 ? "visit" : "visits"}`, ...(row.visitors !== null && estimate ? { meta: `${n(row.visitors)} ${row.visitors === 1 ? "visitor" : "visitors"}` } : {}) }))} />
                ) : (
                  <FluidBarList share emptyLabel="No visit in this period." rows={r.channels.map((c) => ({ label: c.name, value: c.visits, meta: c.sources.slice(0, 3).map((s) => s.name).join(", ") }))} />
                )}
              </section>
              <div className="growth-web-side">
                <CountriesCard frame="section" rows={r.countries.rows} regions={r.countries.regions} off={r.countries.off} file={countryFile} manager={manager} />
                {muted("countries") ? <p className="growth-results-muted">{muted("countries")}</p> : null}
              </div>
            </div>
            <section className="growth-web-section" aria-labelledby="web-pages">
              <SectionHead
                id="web-pages"
                title="Pages"
                aside={pageRows ? (pageRows.rows.length >= 20 && query.all !== "1" ? "The top 20" : `${n(pageRows.rows.length)} ${pageRows.rows.length === 1 ? "page" : "pages"}`) : `${n(r.pages.length)} pages`}
                actions={live ? <SegmentedLinks label="Pages" size="sm" value={pagesTab} href={(t) => href({ pages: t })} options={PAGE_TABS.map((t) => ({ ...t }))} /> : undefined}
              />
              {muted(pagesTab === "all" ? "pages" : pagesTab === "entry" ? "entry_pages" : "exit_pages") ? (
                <p className="growth-results-muted">{muted(pagesTab === "all" ? "pages" : pagesTab === "entry" ? "entry_pages" : "exit_pages")}</p>
              ) : null}
              {pageRows ? <PagesTable rows={pageRows.rows} tab={pagesTab} estimate={estimate} rows_={a.rows} /> : <GrowthPagesTable pages={query.all === "1" ? r.pages : r.pages.slice(0, 20)} />}
              {(pageRows ? pageRows.rows.length >= 20 : r.pages.length > 20) && query.all !== "1" ? <InLink href={href({ all: true })}>Show all</InLink> : null}
            </section>
            {live ? <ActionsSection db={db} q={q} base={r} note={muted("events")} eventsOff={collecting ? null : { href: ids.length === 1 ? `/settings/tracking/${ids[0]}` : "/settings/tracking" }} /> : null}
            {deviceRows ? (
              <section className="growth-web-section" aria-labelledby="web-devices">
                <SectionHead id="web-devices" title="Devices, browsers and systems" aside="By page views" />
                {muted("devices") ? <p className="growth-results-muted">{muted("devices")}</p> : null}
                {deviceRows.rows.length ? (
                  <div className="growth-web-three">
                    <FluidBarList share rows={deviceRows.rows.map((row) => ({ label: DEVICE_WORDS[row.name] ?? row.name, value: row.count ?? row.visits, valueLabel: n(row.count ?? row.visits) }))} />
                    <FluidBarList share rows={(browserRows?.rows ?? []).map((row) => ({ label: softwareName(row.name), value: row.count ?? row.visits, valueLabel: n(row.count ?? row.visits) }))} />
                    <FluidBarList share rows={(osRows?.rows ?? []).map((row) => ({ label: softwareName(row.name), value: row.count ?? row.visits, valueLabel: n(row.count ?? row.visits) }))} />
                  </div>
                ) : (
                  <p className="growth-results-muted">No device counted in this period.</p>
                )}
              </section>
            ) : null}
            {r.remembering ? (
              <section className="growth-web-section" aria-labelledby="web-remember">
                <SectionHead id="web-remember" title="Asked to be remembered" />
                <p className="growth-web-line">
                  {WEBSITE_COPY.answers(r.remembering.yes, r.remembering.no)} {WEBSITE_COPY.remembered(r.remembering.visitors, r.remembering.known)}
                </p>
                <FluidBarList
                  max={100}
                  rows={[...r.remembering.byRegion]
                    .filter((g) => g.yes + g.no > 0)
                    .sort((x, y) => y.yes + y.no - (x.yes + x.no))
                    .map((g) => {
                      const yes = Math.round((g.yes / (g.yes + g.no)) * 100);
                      return { label: REGION_NAMES[g.region], value: yes, valueLabel: `${yes}% said yes`, meta: `${n(g.yes)} yes, ${n(g.no)} no` };
                    })}
                />
              </section>
            ) : null}
            <p className="growth-results-muted growth-web-foot">
              {r.sites.some((s) => ids.includes(s.id)) ? "Device, browser and system are three words from the browser's name, which is not kept. " : null}
              {scope.kind === "growth" ? WEBSITE_COPY.growthPagesWords : r.estimate === "all" ? ESTIMATE_WORDS : r.estimate === "some" ? `${ESTIMATE_WORDS} ${SOME_VIEWS_ONLY}` : WEBSITE_COPY.words}
            </p>
            {q.filters.length ? <p className="growth-results-muted">{a.rows ? "Filtered by the visits themselves: every figure above is of the visits that match." : "This view counts views only: each card says where a filter could not reach it."}</p> : null}
          </>
        )}
      </PageBody>
    </>
  );
}

function PagesTable({ rows, tab, estimate, rows_ }: { rows: readonly BreakdownRow[]; tab: "all" | "entry" | "exit"; estimate: boolean; rows_: boolean }) {
  if (!rows.length) return <p className="growth-results-muted">No page was opened in this period.</p>;
  // A site that does not report time or scroll says nothing there.
  const timed = rows.some((p) => p.seconds !== null);
  const scrolled = rows.some((p) => p.scrollHalfPercent !== null);
  return (
    <Table caption={tab === "all" ? "Pages by views" : tab === "entry" ? "Pages visits began on" : "Pages visits ended on"} density="compact" embedded stack="line">
      <THead>
        <Tr>
          <Th>Page</Th>
          {/*
           * Keyed arrays, not fragments: the table's stacked labels flatten its cells, and a fragment's would share
           * keys.
           */}
          {tab === "all"
            ? [estimate ? <Th key="visitors" numeric>Visitors</Th> : null, <Th key="count" numeric>{rows_ ? "Visits" : "Views"}</Th>, timed ? <Th key="time">Time on page</Th> : null, scrolled ? <Th key="half">Read past half</Th> : null]
            : tab === "entry"
              ? [<Th key="began">{estimate ? "Visits began here" : "Arrivals"}</Th>, estimate ? <Th key="bounce">Bounce rate</Th> : null, estimate ? <Th key="length">Visit length</Th> : null]
              : [<Th key="ended">Visits ended here</Th>, rows_ ? null : <Th key="share">Of its views</Th>]}
        </Tr>
      </THead>
      <TBody>
        {rows.map((p) => (
          <Tr key={p.name}>
            <Td>
              <span className="growth-rv-path">{p.name}</span>
            </Td>
            {tab === "all"
              ? [
                  estimate ? (
                    <Td key="visitors" label="Visitors" numeric>
                      {p.visitors === null ? <span className="growth-muted">None</span> : n(p.visitors)}
                    </Td>
                  ) : null,
                  <Td key="count" label={rows_ ? "Visits" : "Views"} numeric>
                    {n(rows_ ? p.visits : (p.count ?? 0))}
                  </Td>,
                  timed ? (
                    <Td key="time" label="Time on page">
                      {p.seconds === null ? <span className="growth-muted">Not reported</span> : visitLength(p.seconds)}
                    </Td>
                  ) : null,
                  scrolled ? (
                    <Td key="half" label="Read past half">
                      {p.scrollHalfPercent === null ? <span className="growth-muted">Not reported</span> : `${p.scrollHalfPercent.toLocaleString("en-GB")}%`}
                    </Td>
                  ) : null,
                ]
              : tab === "entry"
                ? [
                    <Td key="began" label={estimate ? "Visits began here" : "Arrivals"}>
                      {n(p.visits)}
                    </Td>,
                    estimate ? (
                      <Td key="bounce" label="Bounce rate">
                        {p.bounceRatePercent === null ? <span className="growth-muted">None</span> : `${p.bounceRatePercent.toLocaleString("en-GB")}%`}
                      </Td>
                    ) : null,
                    estimate ? (
                      <Td key="length" label="Visit length">
                        {visitLength(p.seconds)}
                      </Td>
                    ) : null,
                  ]
                : [
                    <Td key="ended" label="Visits ended here">
                      {n(p.visits)}
                    </Td>,
                    rows_ ? null : (
                      <Td key="share" label="Of its views">
                        {p.count ? percent(p.visits, p.count) : <span className="growth-muted">None</span>}
                      </Td>
                    ),
                  ]}
          </Tr>
        ))}
      </TBody>
    </Table>
  );
}

function GrowthPagesTable({ pages }: { pages: ReadonlyArray<{ host: string; path: string; views: number; arrivals: number }> }) {
  if (!pages.length) return <p className="growth-results-muted">No page was opened in this period.</p>;
  return (
    <Table caption="Pages by views" density="compact" embedded stack="line">
      <THead>
        <Tr>
          <Th>Page</Th>
          <Th>Views</Th>
          <Th>Visits began here</Th>
        </Tr>
      </THead>
      <TBody>
        {pages.map((p) => (
          <Tr key={`${p.host}${p.path}`}>
            <Td>
              <span className="growth-rv-path">
                {p.host ? <span className="growth-muted">{p.host}</span> : null}
                {p.path}
              </span>
            </Td>
            <Td label="Views">{n(p.views)}</Td>
            <Td label="Visits began here">{n(p.arrivals)}</Td>
          </Tr>
        ))}
      </TBody>
    </Table>
  );
}
