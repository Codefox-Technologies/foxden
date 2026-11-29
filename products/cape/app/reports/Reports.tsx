"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { Report } from "@/lib/reports/read";
import type { OutboundReport } from "@/lib/reports/outbound-read";
import { EmptyState, LoadFailed } from "../components/States";
import { agentTimes, clearTime, clock, DASH, definitionsCaption, drillHref, freshness, percent, tapeSpan } from "./figures";
import styles from "./Reports.module.css";
import { CallQuality } from "./CallQuality";
import { Loading, Skeleton, SkeletonTiles } from "@/packages/brand/react/Skeleton";
import { HeadBand, ScopeLine, SyncState } from "@/packages/brand/react/Frame";
import { PageHeader } from "@/packages/brand/react/feedback";
import { Figure, FiguresBand, Tiles } from "@/packages/brand/react/Figures";
import { Button, Chip } from "@/packages/brand/react/controls";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { Segmented } from "@/packages/brand/react/Filter";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { Person } from "@/packages/brand/react/Avatar";
import { hueFor } from "@/packages/brand/react/person-hues";
import { ChartFrame } from "@/packages/brand/react/ChartFrame";
import { BarChart, HBars, type ChartBand, type ChartSeries } from "@/packages/brand/react/Charts";
import { Alert, Meter } from "@/packages/brand/react/Notice";
import { Link } from "@/packages/brand/react/Link";
import { Icon } from "@/packages/brand/react/icons";

type Range = "today" | "week" | "custom";
type Rate = Report["totals"]["serviceLevel"];
/** `/api/reports` carries the outbound section beside the rest (stage 10 P2). */
type ReportBody = Report & { outbound: OutboundReport };
type Slot = NonNullable<Report["slots"]>[number];
/** A modest cadence: the API logs one `report.view` an hour for an unchanged view (review 4a M9), and the stamp ticks every second between reads. */
const POLL_MS = 15_000;
/** The page's body column (theme.css `.cape-page`), which the head band's content lines up with. */
const PAGE_MAX = 1180;

const timeIn = (zone: string) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const dayName = (date: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...opts }).format(Date.parse(`${date}T12:00:00Z`));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Reports (stage 4b, plan 02 P4; direction A). A lead sees today, an admin
 * also a week or a custom range, the per-line table, the definitions, the data
 * quality and the CSV export. Every figure is the API's (`lib/reports/read.ts`)
 * (nothing here computes a rate), written as `figures.ts` says: "—" on a zero
 * denominator, "at least" / "at most" where a wait could only be bounded, a
 * board that greys once its figures are over a minute old. A figure links to
 * the calls list where the list has the same filter, and nowhere else.
 */
export default function Reports({ isAdmin }: { isAdmin: boolean }) {
  const [range, setRange] = useState<Range>("today");
  const [custom, setCustom] = useState<{ from: string; to: string } | null>(null);
  const [draft, setDraft] = useState({ from: "", to: "" });
  const [line, setLine] = useState("");
  const [queue, setQueue] = useState("");
  const [campaign, setCampaign] = useState("");
  const [agent, setAgent] = useState("");
  // `final`: a refusal no second read changes (signed out, not a lead, a range or filter it can't show), said without Try again.
  const [state, setState] = useState<{ report: ReportBody | null; fetchedAt: number; error: string | null; final?: boolean }>({ report: null, fetchedAt: 0, error: null });
  const [now, setNow] = useState(() => Date.now());
  const [revision, setRevision] = useState(0);

  // The lines and queues of the last report, so the switcher stays put while the next one loads.
  const [known, setKnown] = useState<Report["scope"] | null>(null);

  // No custom range chosen yet: nothing to read.
  const query = useMemo(() => {
    if (range === "custom" && !custom) return null;
    const p = new URLSearchParams({ range });
    if (range === "custom" && custom) { p.set("from", custom.from); p.set("to", custom.to); }
    if (line) p.set("line", line);
    if (queue) p.set("queue", queue);
    if (campaign) p.set("campaign", campaign);
    if (agent) p.set("agent", agent);
    return p.toString();
  }, [range, custom, line, queue, campaign, agent]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    let stopped = false, timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    setState({ report: null, fetchedAt: 0, error: null });
    if (query === null) return;
    async function read() {
      clearTimeout(timer);
      try {
        const get = (q: string) => fetch(`/api/reports?${q}`, { cache: "no-store", credentials: "same-origin", signal: controller.signal });
        let res = await get(query!);
        let body = await res.json().catch(() => null);
        // Over more than a week the API leaves the outbound section out; it is read next, on its own (stage 10).
        if (res.ok && body?.outbound === null) {
          const base = body;
          res = await get(`${query}&section=outbound`);
          body = await res.json().catch(() => null);
          if (res.ok) body = { ...base, outbound: body?.outbound };
        }
        if (stopped) return;
        if (!res.ok) setState(s => ({ ...s, error: problem(res.status, body), final: res.status < 500 }));
        else { setState({ report: body as ReportBody, fetchedAt: Date.now(), error: null }); setKnown((body as Report).scope); }
      } catch {
        if (!stopped) setState(s => ({ ...s, error: "Cape could not be reached. Retrying.", final: false }));
      } finally {
        if (!stopped) timer = setTimeout(() => { if (!document.hidden) void read(); else timer = setTimeout(read, POLL_MS); }, POLL_MS);
      }
    }
    const onShow = () => { if (!document.hidden) void read(); };
    void read();
    document.addEventListener("visibilitychange", onShow);
    return () => { stopped = true; controller.abort(); clearTimeout(timer); document.removeEventListener("visibilitychange", onShow); };
  }, [query, revision]);

  const r = state.report;
  const fresh = r ? freshness(now, state.fetchedAt, r.quality.projectorLagMs ?? 0) : null;
  const stale = !!fresh?.stale;
  const notProjected = r?.quality.notProjected.calls ?? 0;
  const narrowed = !!line || !!queue;
  const view = { range: r?.window.range ?? range, narrowed };
  const caption = r ? definitionsCaption(r.definitions, queue ? r.scope.queues.filter(q => q.id === queue) : r.scope.queues) : null;
  const lineName = line && r ? r.scope.lines.find(l => l.id === line)?.label : null;

  // Freshness, once, in the head: live while the figures are fresh; past a minute they are stale and say so.
  const stamp = fresh && <span className={styles.fresh} data-stale={stale || undefined}>
    <SyncState tone={stale ? "error" : "live"}><span aria-live="off">{fresh.text}</span></SyncState>
    {notProjected > 0 && <Chip size="sm" tone="quiet">{plural(notProjected, "call")} not projected</Chip>}
  </span>;
  const exportLink = isAdmin && query ? <Button asChild size="sm" leading={<Icon name="download" />}><a href={`/api/reports/export.csv?${query}`} download>Export CSV</a></Button> : null;
  // While the first read is out, the freshness stamp's place is held (it is the head's only data-driven part).
  const head = <>
    <PageHeader size="overview" title="Reports" description={r ? describe(r, lineName) : "Service on every line, in the centre's time."}
      actions={<>{stamp || (!state.error && query !== null ? <Skeleton width={150} height={15} /> : null)}{exportLink}</>} />
    <ScopeLine icon={<Icon name="headset" />} scope={lineName ?? "Every line"}>{`${queue && r ? `, ${r.scope.queues.find(q => q.id === queue)?.name ?? "one queue"}` : ""}, inbound calls by the slot they left the queue · read again every ${POLL_MS / 1000} seconds, greyed once a minute old`}</ScopeLine>
  </>;

  const controls = (isAdmin || (known && (known.lines.length > 1 || known.queues.length > 1))) && <ToolbarBand label="Choose what to report">
    {isAdmin && <Segmented label="Period" value={range} onValueChange={value => setRange(value as Range)}
      options={[{ value: "today", label: "Today" }, { value: "week", label: "This week" }, { value: "custom", label: "Custom range" }]} />}
    {isAdmin && range === "custom" && <form className={styles.custom} onSubmit={event => { event.preventDefault(); if (draft.from && draft.to) setCustom({ ...draft }); }}>
      <label><span>From</span><input className="fx-input fx-input-sm" type="date" required value={draft.from} onChange={e => setDraft(d => ({ ...d, from: e.target.value }))} /></label>
      <label><span>To</span><input className="fx-input fx-input-sm" type="date" required value={draft.to} min={draft.from || undefined} onChange={e => setDraft(d => ({ ...d, to: e.target.value }))} /></label>
      <Button size="sm" type="submit">Show</Button>
    </form>}
    {known && known.lines.length > 1 && <div className={styles.lines}><Segmented label="Line" value={line} onValueChange={setLine}
      options={[{ value: "", label: "All lines" }, ...known.lines.map(l => ({ value: l.id, label: l.label }))]} /></div>}
    {known && known.queues.length > 1 && <label className={styles.queue}><span className="fx-sr-only">Queue</span>
      <select className={`fx-select fx-btn-sm ${styles.pick}`} value={queue} onChange={e => setQueue(e.target.value)}><option value="">All queues</option>{known.queues.map(q => <option key={q.id} value={q.id}>{q.name}</option>)}</select>
    </label>}
  </ToolbarBand>;

  if (!r) return <main className="fx-page">
    <HeadBand composition="overview" maxWidth={PAGE_MAX}>{head}{controls}
      {!state.error && query !== null && <div aria-hidden><SkeletonTiles count={4} /></div>}</HeadBand>
    <div className={styles.body}>
      {state.error ? <LoadFailed message={state.error} onRetry={state.final ? undefined : () => setRevision(v => v + 1)} />
        : query === null ? <p className={styles.muted}>Choose the first and last day, then Show.</p>
        : <Loading label="Loading reports"><div className={styles.board}><div className="fx-card"><CardBody><Skeleton width={180} height={18} /><Skeleton height={180} style={{ marginTop: 24 }} /></CardBody></div></div></Loading>}
    </div>
  </main>;

  const t = r.totals, slot = r.slots, days = r.window.days > 1;
  const period = r.window.range === "today" ? "today" : r.window.range === "week" ? "this week" : "in this range";
  const sl = percent(t.serviceLevel);
  const slWords = `Service level ${sl.bound ? `${sl.bound} ` : ""}${sl.text === DASH ? "not available, nothing to divide by" : sl.text}, ${caption!.within}`;
  const answeredHref = t.answered ? drillHref("answered", view) : null, abandonedHref = t.abandoned ? drillHref("abandoned", view) : null;
  const missedHref = r.missed.total ? drillHref("missed", view) : null, voicemailHref = r.missed.voicemails ? drillHref("voicemail", view) : null;
  return <main className="fx-page">
    <HeadBand composition="overview" maxWidth={PAGE_MAX}>{head}{controls}
      {/* One figure leads (service level); the three beside it open the calls they count, where the calls list has that filter. */}
      <div data-stale={stale || undefined} className={styles.summary}><Tiles label="Service at a glance">
        <Figure lead icon={<Icon name="headset" />} name="Service level" value={sl.text} unit={caption!.within}
          detail={sl.text === DASH ? "Nothing has left the queue yet, so there is nothing to divide by"
            : <>{sl.bound ? `${sl.bound[0].toUpperCase()}${sl.bound.slice(1)}: some waits could only be bounded · ` : ""}{plural(t.unserved.total, "call")} unserved</>}
          foot={caption!.mixed ? <Link href="#definitions" data-mixed-marker>Mixed definitions</Link> : `Timed out ${t.unserved.timedOut} · nobody signed in ${t.unserved.rejectedEmpty} · exit unknown ${t.unserved.unknownExit}`}>
          {t.serviceLevel.value !== null && <Meter inline tone="accent" label={slWords} value={Math.round(t.serviceLevel.value * 100)} max={100} />}
        </Figure>
        <Figure name="Answered" value={t.answered} href={answeredHref ?? undefined}
          detail={t.entered ? <>{percent(t.answeredOfEntered).text} of {plural(t.entered, "queued call")}</> : "Nothing has left the queue yet"} />
        <Figure name="Abandoned" value={t.abandoned} href={abandonedHref ?? undefined} detail={<RateText rate={t.abandonRate} suffix=" of answered + abandoned" />} />
        <Figure name={`Missed ${period}`} value={r.missed.total} href={missedHref ?? undefined}
          detail={r.missed.withheld ? `${r.missed.withheld} from a withheld number` : "Callers no agent took"} />
      </Tiles></div>
    </HeadBand>
    <div className={styles.body}>
    {(stale || state.error) && <Alert tone="warning" data-board-stale>
      {state.error ? `${state.error} ` : ""}{stale ? `These figures are ${fresh!.text.replace("Updated ", "").replace(" ago", "")} old${(r.quality.projectorLagMs ?? 0) > 60_000 ? ": Reports is behind the calls and catches up on its own" : ""}. They are greyed until they are fresh.` : ""}
    </Alert>}
    {/* `scope.queueAppliesTo`: a queue filter narrows the queue's own figures only, said where it doesn't, not left implied. */}
    {r.scope.queueId && <p className={styles.muted} data-queue-scope>Missed calls, arrivals and the worklist belong to a line, not a queue: those show every queue’s.</p>}
    <div className={styles.board} data-stale={stale || undefined}>
      <FiguresBand label="Waits and messages">
        <Figure name="Average answer" value={clock(t.asa.ms)} unit={t.asa.atMost ? "at most" : undefined}
          detail={t.asa.missing ? `${plural(t.asa.missing, "wait")} unknown, left out` : "Average speed of answer"} />
        <Figure name="Longest wait" value={clock(t.longestWait.ms)} unit={t.longestWait.atMost ? "at most" : undefined}
          detail={t.longestWait.missing ? `${plural(t.longestWait.missing, "unknown wait")} not in it` : "Any call that left the queue"} />
        <Figure name="Short abandons" value={t.short} detail={`Callers who hung up ${caption!.short}: in neither rate`} />
        <Figure name="Voicemails" value={r.missed.voicemails} href={voicemailHref ?? undefined} detail={`Left ${period}`} />
      </FiguresBand>

      <section className="fx-card" aria-label={days ? "Calls by day" : "Calls through the day"}>
        <CardHeader title={days ? "Calls by day" : "Calls through the day"} aside={busiest(r, slot)} />
        <CardBody>
          {days ? <DaysChart days={r.days} /> : slot ? <DayTape slots={slot} zone={r.zone} now={now} live={r.window.range === "today"} /> : null}
          {!days && <p className={styles.muted}>A shaded column is a slot outside the line’s hours. Calls count in the 15-minute slot they left the queue.</p>}
        </CardBody>
      </section>

      <FiguresBand label="Worklist">
        <Figure name="Cleared" value={r.worklist.done} detail={`Voicemails and missed calls closed ${period}`} />
        <Figure name="New" value={r.worklist.created} detail={`Added ${period}`} />
        <Figure name="Mean time to clear" value={clearTime(r.worklist.meanClearMs)} />
        <Figure name="Longest to clear" value={clearTime(r.worklist.maxClearMs)} />
      </FiguresBand>

      <Agents report={r} queued={!!queue} />

      <Outbound o={r.outbound} period={period} days={days} isAdmin={isAdmin} campaign={campaign} agent={agent} onCampaign={setCampaign} onAgent={setAgent}
        exportHref={isAdmin && query ? `/api/reports/export.csv?${query}&section=outbound` : null} lineFiltered={!!r.scope.numberId} />

      {isAdmin && <PerLine report={r} />}

      <CallQuality />

      <footer className={styles.footer} id="definitions" aria-label="How these figures are counted">
        <p><strong>Service level</strong> is calls answered {caption!.within} out of every call that left the queue, except callers who hung up {caption!.short} (short abandons).
          {" "}<strong>At least</strong> and <strong>at most</strong> mark a figure resting on a wait Cape could only bound; the truth can only be better than shown.
          {r.totals.failure === null && " System failures are not measured yet, so they are not in these figures."}</p>
        {caption!.mixed && <p data-mixed><Chip size="sm" tone="quiet">Mixed definitions</Chip> These figures span a change to the threshold:{" "}
          {r.definitions.versions.map(v => `${plural(v.visits, "call")} at ${v.slThresholdSeconds} s / ${v.shortAbandonSeconds} s`).join(", ")}. Each call is counted under the setting it met.</p>}
        {isAdmin && <Definitions report={r} />}
      </footer>
    </div>
    </div>
  </main>;
}

/** Why a call was decided but never placed (`lib/engine/outbound.ts` `endUnplaced`), as a lead reads it, it showed "outbound-off 1". */
const UNPLACED_WORDS: Record<string, string> = {
  "outbound-off": "outbound calling off on the server", "agent-not-joined": "agent's phone never joined", "agent-hung-up": "agent hung up first",
  "agent-left": "agent left first", "room-ended": "call ended before dialling",
};

function problem(status: number, body: { code?: string; message?: string; issues?: { message: string }[] } | null) {
  if (status === 401) return "Your session expired. Sign in again.";
  if (status === 403) return "Reports are for team leads and managers.";
  if (body?.code === "zone_refused") return body.message ?? "The centre's time zone cannot be reported on for this range.";
  if (status === 400) return body?.issues?.[0]?.message ? `That range cannot be shown: ${body.issues[0].message}.` : "That range cannot be shown.";
  // A line, queue, campaign or agent this viewer can't see (or one since removed): no retry brings it back.
  if (status === 404) return "That line, queue, campaign or agent isn’t one you can report on (it may have been removed). Choose another in the filters.";
  return "Reports could not be loaded. Retrying.";
}

function describe(r: Report, line: string | null | undefined) {
  const on = line ? `on ${line}` : "on every line";
  const when = r.window.range === "today" ? `Today, ${dayName(r.window.from, { weekday: "long", day: "numeric", month: "long" })}`
    : r.window.from === r.window.to ? dayName(r.window.from, { weekday: "long", day: "numeric", month: "long", year: "numeric" })
    : `${dayName(r.window.from, { day: "numeric", month: "short" })} to ${dayName(r.window.to, { day: "numeric", month: "short", year: "numeric" })}`;
  return `${when}, ${on}, in the centre's time (${r.zone}).`;
}

function busiest(r: Report, slots: Report["slots"]) {
  const arrivals = r.arrivals.total;
  if (!arrivals) return "No calls yet.";
  const out = r.arrivals.outOfHours ? ` · ${r.arrivals.outOfHours} out of hours` : "";
  if (r.window.days > 1 || !slots) {
    const top = r.days.reduce((a, d) => (d.arrivals > a.arrivals ? d : a), r.days[0]);
    return `${plural(arrivals, "call")}${out} · busiest ${dayName(top.date, { weekday: "short", day: "numeric", month: "short" })}, ${top.arrivals}`;
  }
  const fmt = timeIn(r.zone), hours = new Map<string, number>();
  for (const s of slots) { const h = fmt.format(Date.parse(s.start)).slice(0, 2); hours.set(h, (hours.get(h) ?? 0) + s.arrivals); }
  const [hour, n] = [...hours].reduce((a, b) => (b[1] > a[1] ? b : a));
  return `${plural(arrivals, "call")}${out} · busiest hour ${hour}:00, ${n} ${n === 1 ? "call" : "calls"}`;
}

function RateText({ rate, suffix }: { rate: Rate; suffix: string }) {
  const p = percent(rate);
  return <>{p.bound ? `${p.bound} ` : ""}{p.text}{p.text === DASH ? " rate: nothing to divide by" : suffix}</>;
}

/** Consecutive slot indices where `test` holds, as the chart's shaded bands. */
function runs(count: number, test: (i: number) => boolean, label: string): ChartBand[] {
  const bands: ChartBand[] = [];
  for (let i = 0; i < count; i++) if (test(i)) { const last = bands.at(-1); if (last && last.to === i - 1) last.to = i; else bands.push({ from: i, to: i, label }); }
  return bands;
}
const outcomeSeries = (rows: { answered: number; abandoned: number; short: number; unserved: number }[]): ChartSeries[] => [
  // Answered is Cape's own series (series 1, the species colour); short abandons, in neither rate, stay grey.
  { label: "Answered", values: rows.map(r => r.answered), series: 1 }, { label: "Abandoned", values: rows.map(r => r.abandoned), series: 2 },
  { label: "Short abandon", values: rows.map(r => r.short), tone: "neutral" }, { label: "Unserved", values: rows.map(r => r.unserved), series: 3 },
];

/** One column per 15-minute slot, by the slot each queue visit left in (BK-4): answered, abandoned, short, unserved, stacked; closed hours shaded; now marked. */
function DayTape({ slots, zone, now, live }: { slots: Slot[]; zone: string; now: number; live: boolean }) {
  const span = tapeSpan(slots, live ? now : 0), shown = slots.slice(span.from, span.to);
  const fmt = timeIn(zone);
  const startMs = Date.parse(shown[0].start), endMs = Date.parse(shown[shown.length - 1].start) + 15 * 60_000;
  const nowAt = live && now >= startMs && now < endMs ? (now - startMs) / (15 * 60_000) : undefined;
  return <ChartFrame height={240}>{width => <BarChart label="Calls through the day, by the 15-minute slot they left the queue" width={width} height={240} stacked
    categories={shown.map(s => fmt.format(Date.parse(s.start)))} series={outcomeSeries(shown)} bands={runs(shown.length, i => shown[i].inHours === false, "Closed hours")}
    now={nowAt} nowLabel="Now" />}</ChartFrame>;
}

/** A week or a custom range: one column per day, the same stack as the day tape. */
function DaysChart({ days }: { days: Report["days"] }) {
  const many = days.length > 14;
  return <ChartFrame height={240}>{width => <BarChart label="Calls by day" width={width} height={240} stacked
    categories={days.map(d => dayName(d.date, many ? { day: "numeric", month: "short" } : { weekday: "short", day: "numeric" }))} series={outcomeSeries(days)} />}</ChartFrame>;
}

function Rate({ rate }: { rate: Rate }) {
  const p = percent(rate);
  return <>{p.bound && <span className={styles.bound}>{p.bound} </span>}{p.text}</>;
}
const Bounded = ({ atMost, text }: { atMost: boolean; text: string }) => <>{atMost && <span className={styles.bound}>at most </span>}{text}</>;
/** A row's agent: the person, in their own hue (canon 7.9), never ranked. */
const Agent = ({ userId, name }: { userId: string; name: string }) => <Person name={name} size="xs" hue={hueFor(userId)} />;

/** The admin's comparison: one row per line (and per queue when there is more than one), the same figures as the tiles. */
function PerLine({ report: r }: { report: Report }) {
  const rows = (list: { key: string; name: string; f: Report["totals"] }[], head: string) => <Table caption={`By ${head.toLowerCase()}`} wide>
    <THead><Tr><Th>{head}</Th><Th numeric>Queued</Th><Th numeric>Answered</Th><Th numeric>Service level</Th><Th numeric>Average answer</Th>
      <Th numeric>Longest wait</Th><Th numeric>Abandoned</Th><Th numeric>Abandon rate</Th><Th numeric>Short</Th><Th numeric>Unserved</Th></Tr></THead>
    <TBody>{list.map(({ key, name, f }) => <Tr key={key}><Th scope="row">{name}</Th><Td numeric>{f.entered}</Td><Td numeric>{f.answered}</Td>
      <Td numeric><Rate rate={f.serviceLevel} /></Td><Td numeric><Bounded atMost={f.asa.atMost} text={clock(f.asa.ms)} /></Td>
      <Td numeric><Bounded atMost={f.longestWait.atMost} text={clock(f.longestWait.ms)} /></Td>
      <Td numeric>{f.abandoned}</Td><Td numeric><Rate rate={f.abandonRate} /></Td><Td numeric>{f.short}</Td><Td numeric>{f.unserved.total}</Td></Tr>)}</TBody>
  </Table>;
  return <section className="fx-card">
    <CardHeader title="By line" aside="Queue visits, by the line the caller dialled" />
    {r.perLine.length ? rows(r.perLine.map(l => ({ key: l.numberId, name: l.label, f: l.figures })), "Line") : <CardBody><EmptyState bare hint="No calls left a queue in this range." /></CardBody>}
    {r.perQueue.length > 1 && rows(r.perQueue.map(q => ({ key: q.queueId, name: q.name, f: q.figures })), "Queue")}
  </section>;
}

/**
 * Stage 4c (plan 02 P5; founder decision D6): each agent's calls, talk, hold, wrap and items cleared, for leads and
 * admins only (the API refuses everyone else). Rows in the API's order, which is by name: no sort control, no rank and
 * nothing singled out, because this is not a leaderboard. Talk Cape could not time is a dash and counted beside it,
 * never 0:00; a wrap the grace or the next call ended, rather than a wrap-up, is said as inferred.
 */
function Agents({ report: r, queued }: { report: Report; queued: boolean }) {
  const list = r.agents;
  return <section className="fx-card" aria-label="Agents">
    <CardHeader title="Agents" aside="Calls each agent took, by the slot they left them. Listed by name." />
    {queued && <CardBody><p className={styles.muted} data-agents-by-line>Agents are counted by line, not by queue: this table is every queue on {r.scope.numberId ? "this line" : "every line"}.</p></CardBody>}
    {list.length ? <Table caption="Agents table" data-agents>
      <THead><Tr><Th>Agent</Th><Th numeric>Calls</Th><Th numeric>Talk</Th><Th numeric>Hold</Th><Th numeric>Wrap</Th><Th numeric>Cleared</Th></Tr></THead>
      <TBody>{list.map(a => {
        const t = agentTimes(a);
        return <Tr key={a.userId}><Th scope="row"><Agent userId={a.userId} name={a.name} /></Th><Td numeric>{a.calls}</Td>
          <Td numeric>{t.talk}{t.talkNote && <> <span className={styles.note}>{t.talkNote}</span></>}</Td>
          <Td numeric>{t.hold}</Td>
          <Td numeric>{t.wrap}{t.wrapNote && <> <span className={styles.note}>{t.wrapNote}</span></>}</Td>
          <Td numeric>{a.cleared}</Td></Tr>;
      })}</TBody>
    </Table> : <CardBody><EmptyState bare hint="No agent took a call in this range." /></CardBody>}
  </section>;
}

/** The admin's footer: T and S in force, the flags, BK-4's attribution, the failure register, and how much rests on uncertain timing. */
function Definitions({ report: r }: { report: Report }) {
  const d = r.definitions, q = r.quality, flags = Object.entries(d.flags);
  return <>
    {(() => {
      // Only what is not zero: a line of zeros says nothing a person can act on.
      const parts = [q.bounded > 0 && `${plural(q.bounded, "wait")} bounded (at most)`, q.unknown > 0 && `${plural(q.unknown, "wait")} unknown`,
        q.restatedSlots > 0 && `${plural(q.restatedSlots, "slot")} restated`, q.heldSlots > 0 && `${plural(q.heldSlots, "slot")} held for a restatement run`,
        q.notProjected.calls > 0 && `${plural(q.notProjected.calls, "call")} not projected (${q.notProjected.failing} failing, ${q.notProjected.quarantined} quarantined, ${q.notProjected.held} held)`,
        q.projectorLagMs ? `projector ${Math.round(q.projectorLagMs / 1000)} s behind` : ""].filter(Boolean);
      return parts.length ? <p data-quality>Data quality: {parts.join(" · ")}.</p> : null;
    })()}
    <details className={styles.defs}>
      <summary>Definitions and counting rules</summary>
      <dl>
        <dt>Thresholds</dt><dd>{d.versions.length ? d.versions.map(v => `T ${v.slThresholdSeconds} s, S ${v.shortAbandonSeconds} s (${plural(v.visits, "call")})`).join("; ")
          : r.scope.queues.map(x => `${x.name}: T ${x.slThresholdSeconds} s, S ${x.shortAbandonSeconds} s`).join("; ")}. Set per queue in Settings → Queue; a change applies to new calls only.</dd>
        <dt>Flags</dt><dd>{flags.map(([k, v]) => `${k} ${v ? "on" : "off"}`).join(", ")}: every contract flag is off.</dd>
        <dt>Service level</dt><dd>{d.serviceLevel}</dd>
        <dt>Abandon rate</dt><dd>{d.abandonRate}</dd>
        <dt>Unserved</dt><dd>{d.unserved}</dd>
        <dt>Uncertain waits</dt><dd>{d.bounded}</dd>
        <dt>Answered</dt><dd>{d.answeredOfEntered}</dd>
        <dt>Transfers</dt><dd>{d.transfers}</dd>
        <dt>Hours</dt><dd>{d.inHours}</dd>
        <dt>Failures</dt><dd>{r.failureRegister.measured ? "Measured." : d.failure}</dd>
        <dt>Which slot</dt><dd><ul>{d.attribution.map(a => <li key={a}>{a}</li>)}</ul></dd>
      </dl>
    </details>
  </>;
}

type OutFigures = OutboundReport["totals"];
const rateOf = (rate: OutFigures["connectRate"]) => percent(rate).text;
const talkOf = (f: OutFigures) => f.talk.timed ? clock(f.talk.ms) : DASH;

/**
 * Stage 10 P2 (plan 07): the outbound activity report, dials, connects, contacts, talk and outcomes, by agent, by
 * campaign and (over more than a day) by day, every figure the API's (`lib/reports/outbound.ts` holds the definitions).
 * Its own campaign and agent filters narrow this section only. Agents are listed by name, never ranked (D6).
 */
function Outbound({ o, period, days, isAdmin, campaign, agent, onCampaign, onAgent, exportHref, lineFiltered }: { o: OutboundReport; period: string; days: boolean;
  isAdmin: boolean; campaign: string; agent: string; onCampaign: (v: string) => void; onAgent: (v: string) => void; exportHref: string | null;
  /** The board is filtered to a line, which outbound figures ignore (`lib/reports/outbound-read.ts`): said, not implied. */
  lineFiltered?: boolean }) {
  const t = o.totals, empty = t.dials === 0 && t.notDialled === 0;
  const table = (label: string, head: string, rows: { key: string; name: ReactNode; f: OutFigures }[]) => <Table caption={label} data-outbound-table={label}>
    <THead><Tr><Th>{head}</Th><Th numeric>Dials</Th><Th numeric>Connects</Th><Th numeric>Connect rate</Th><Th numeric>Contacts</Th><Th numeric>Contact rate</Th><Th numeric>Talk</Th><Th numeric>Per contact</Th></Tr></THead>
    <TBody>{rows.map(({ key, name, f }) => <Tr key={key}><Th scope="row">{name}</Th><Td numeric>{f.dials}</Td><Td numeric>{f.connects}</Td>
      <Td numeric>{rateOf(f.connectRate)}</Td><Td numeric>{f.contacts}</Td><Td numeric>{rateOf(f.contactRate)}</Td>
      <Td numeric>{talkOf(f)}{f.talk.untimed > 0 && <> <span className={styles.note}>{f.talk.untimed} untimed</span></>}</Td>
      <Td numeric>{clock(f.talk.perContactMs)}</Td></Tr>)}</TBody>
  </Table>;
  const results = [["answered with no agent (abandoned)", t.results.abandoned], ["busy", t.results.busy], ["no answer", t.results.noAnswer], ["invalid number", t.results.invalid], ["failed", t.results.failed],
    ["hung up while ringing", t.results.cancelled], ["still ringing", t.results.open]] as const;
  const filters = (o.scope.campaigns.length > 0 || o.scope.agents.length > 1 || (isAdmin && exportHref)) && <ToolbarBand label="Narrow the outbound figures">
    {o.scope.campaigns.length > 0 && <select className={`fx-select fx-btn-sm ${styles.pick}`} value={campaign} onChange={e => onCampaign(e.target.value)} aria-label="Campaign">
      <option value="">All campaigns</option>{o.scope.campaigns.map(c => <option key={c.campaignId || "none"} value={c.campaignId}>{c.name}</option>)}</select>}
    {o.scope.agents.length > 1 && <select className={`fx-select fx-btn-sm ${styles.pick}`} value={agent} onChange={e => onAgent(e.target.value)} aria-label="Agent">
      <option value="">All agents</option>{o.scope.agents.map(a => <option key={a.userId} value={a.userId}>{a.name}</option>)}</select>}
    {isAdmin && exportHref && <Button asChild size="sm" leading={<Icon name="download" />}><a href={exportHref} download>Export outbound CSV</a></Button>}
  </ToolbarBand>;
  return <section className="fx-card" aria-label="Outbound" data-outbound>
    <CardHeader title="Outbound" aside={`Calls dialled ${period}, on the day they were dialled. Listed by name.${lineFiltered ? " Every line’s: the line filter doesn’t narrow outbound calls." : ""}`} />
    {filters}
    {empty ? <CardBody><div data-outbound-empty><EmptyState bare filtered={!!(campaign || agent)} hint={`No calls were dialled ${period}${campaign || agent ? " for this choice" : ""}.`} /></div></CardBody> : <>
      <CardBody>
        <FiguresBand label="Outbound calls" data-outbound-tallies>
          <Figure name="Dials" value={t.dials} detail={t.unknownPlacement ? `${t.unknownPlacement} not sure they rang` : "Every call placed"} />
          <Figure name="Connects" value={t.connects} detail={`${rateOf(t.connectRate)} of dials`} />
          <Figure name="Contacts" value={t.contacts} detail={`${rateOf(t.contactRate)} of dials`} />
          <Figure name="Talk" value={talkOf(t)} detail={`${clock(t.talk.perContactMs)} per contact${t.talk.untimed ? ` · ${t.talk.untimed} untimed` : ""}`} />
        </FiguresBand>
        <p className={styles.outLine} data-outbound-not-dialled><span>Not dialled:</span> {t.notDialled}{o.notDialled.reasons.length ? ` · ${o.notDialled.reasons.map(r => `${UNPLACED_WORDS[r.reason] ?? r.reason.replace(/[_-]/g, " ")} ${r.calls}`).join(", ")}` : ""}</p>
        <p className={styles.outLine} data-outbound-results><span>Not connected:</span> {results.filter(([, n]) => n > 0).map(([w, n]) => `${n} ${w}`).join(" · ") || "none"}</p>
        {o.outcomes.length > 0 && <ChartFrame height={o.outcomes.length * 40}>{width => <HBars label="Outcomes of the connects" width={width}
          rows={o.outcomes.map(x => ({ label: x.outcome, value: x.connects, tone: x.noWrapup ? "neutral" : "accent" }))} />}</ChartFrame>}
      </CardBody>
      {table("Outbound by agent", "Agent", o.byAgent.map(a => ({ key: a.userId, name: <Agent userId={a.userId} name={a.name} />, f: a.figures })))}
      {o.byCampaign.length > 0 && table("Outbound by campaign", "Campaign", o.byCampaign.map(c => ({ key: c.campaignId || "none", name: c.name, f: c.figures })))}
      {days && table("Outbound by day", "Day", o.byDay.map(d => ({ key: d.date, name: dayName(d.date, { weekday: "short", day: "numeric", month: "short" }), f: d.figures })))}
    </>}
    <CardBody><p className={styles.muted}>A <strong>connect</strong> is a dial answered with the agent there; a <strong>contact</strong> is a connect whose wrap-up outcome counts as a contact, so a voicemail machine or a wrong number is a connect, not a contact. A call answered after the agent had left is <strong>abandoned</strong>, not a connect.</p></CardBody>
  </section>;
}
