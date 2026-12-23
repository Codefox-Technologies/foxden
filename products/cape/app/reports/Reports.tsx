"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { PersonReport, Report } from "@/lib/reports/read";
import type { OutboundReport } from "@/lib/reports/outbound-read";
import { Page } from "../components/Page";
import { EmptyState, LoadFailed, NotFoundState } from "../components/States";
import { callsHref, clock, dayLabel, DASH, freshness, hourly, percent, periodWords, spent, withinWords, type Period } from "./figures";
import { PeriodChoice } from "./PeriodChoice";
import { outcomeLabel } from "../calls/types";
import styles from "./Reports.module.css";
import { Loading, SkeletonTiles } from "@/packages/brand/react/Skeleton";
import { SectionHead, SyncState } from "@/packages/brand/react/Frame";
import { Figure, FiguresBand, Tiles } from "@/packages/brand/react/Figures";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { Menu, MenuButton, MenuContent, MenuItem, MenuRadioGroup, MenuRadioItem, MenuSeparator } from "@/packages/brand/react/Popover";
import { FluidBarList, FluidChartSkeleton, FluidColumns } from "@/packages/brand/react/FluidCharts";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { Person } from "@/packages/brand/react/Avatar";
import { hueFor } from "@/packages/brand/react/person-hues";
import { Link } from "@/packages/brand/react/Link";
import { Icon } from "@/packages/brand/react/icons";

type Pick = { userId: string; name: string };
type TeamBody = Report & { kind: "team"; outbound: OutboundReport | null; people: Pick[] };
type PersonBody = PersonReport & { people: Pick[] };
type Body = TeamBody | PersonBody;
type View = { period: Period; from?: string; to?: string; agent?: string };
type Viewer = { id: string; lead: boolean; admin: boolean };

/** The API logs one view an hour for an unchanged view, and the stamp is re-read every second between reads. */
const POLL_MS = 15_000;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const longDate = (date: string, year = false) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", ...(year ? { year: "numeric" } : {}) })
  .format(Date.parse(`${date}T12:00:00Z`));
const shortDate = (date: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short" }).format(Date.parse(`${date}T12:00:00Z`));

export default function Reports({ viewer, initialPerson }: { viewer: Viewer; initialPerson: string }) {
  const [period, setPeriod] = useState<Period>("today");
  const [custom, setCustom] = useState<{ from: string; to: string } | null>(null);
  const [person, setPerson] = useState(viewer.lead ? initialPerson : "me");
  const [state, setState] = useState<{ body: Body | null; fetchedAt: number; error: { status: number; reason?: string } | null }>({ body: null, fetchedAt: 0, error: null });
  const [people, setPeople] = useState<Pick[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [revision, setRevision] = useState(0);

  const query = useMemo(() => {
    if (period === "custom" && !custom) return null;
    const p = new URLSearchParams({ range: period });
    if (period === "custom" && custom) { p.set("from", custom.from); p.set("to", custom.to); }
    if (person) p.set("person", person);
    return p.toString();
  }, [period, custom, person]);

  useEffect(() => {
    if (!viewer.lead) return;
    const url = new URL(window.location.href);
    if (person) url.searchParams.set("person", person); else url.searchParams.delete("person");
    window.history.replaceState(null, "", url);
  }, [person, viewer.lead]);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  useEffect(() => {
    let stopped = false, timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    setState({ body: null, fetchedAt: 0, error: null });
    if (query === null) return;
    async function read() {
      clearTimeout(timer);
      try {
        const get = (q: string) => fetch(`/api/reports?${q}`, { cache: "no-store", credentials: "same-origin", signal: controller.signal });
        let res = await get(query!);
        let body = await res.json().catch(() => null);
        if (res.ok && body?.kind === "team" && body.outbound === null) {
          const base = body;
          res = await get(`${query}&section=outbound`);
          body = await res.json().catch(() => null);
          if (res.ok) body = { ...base, outbound: body?.outbound };
        }
        if (stopped) return;
        if (!res.ok) setState(s => ({ ...s, error: { status: res.status, reason: body?.reason ?? body?.code } }));
        else { setState({ body: body as Body, fetchedAt: Date.now(), error: null }); if ((body as Body).people?.length) setPeople((body as Body).people); }
      } catch {
        if (!stopped) setState(s => ({ ...s, error: { status: 0 } }));
      } finally {
        if (!stopped) timer = setTimeout(() => { if (!document.hidden) void read(); else timer = setTimeout(read, POLL_MS); }, POLL_MS);
      }
    }
    const onShow = () => { if (!document.hidden) void read(); };
    void read();
    document.addEventListener("visibilitychange", onShow);
    return () => { stopped = true; controller.abort(); clearTimeout(timer); document.removeEventListener("visibilitychange", onShow); };
  }, [query, revision]);

  const r = state.body;
  const fresh = r ? freshness(now, state.fetchedAt, r.quality.projectorLagMs ?? 0) : null;
  const stale = !!fresh?.stale;
  const self = person === "me" || person === viewer.id;
  const who = !viewer.lead || self ? "me" : person ? "one" : "team";
  const known = r?.kind === "person" ? r.person.name : people.find(p => p.userId === person)?.name;
  const named = known ?? "This person";
  // Someone not (or not yet) known by name is just Statistics: a wrong address must not read as a person's page.
  const title = who === "me" ? "My statistics" : who === "one" && known ? `${known}’s statistics` : "Statistics";
  const view: View = { period, ...(custom && period === "custom" ? custom : {}), ...(who !== "team" ? { agent: r?.kind === "person" ? r.person.userId : person === "me" ? viewer.id : person } : {}) };

  const toolbar = <ToolbarBand label="Choose the period and whose figures">
    <PeriodChoice period={period} onPeriod={setPeriod} custom={custom} onCustom={setCustom} />
    {viewer.lead && <Menu>
      <MenuButton size="sm" label="Showing" value={who === "team" ? "Team" : who === "me" ? "Me" : named} />
      <MenuContent>
        <MenuRadioGroup value={who === "team" ? "" : who === "me" ? "me" : person} onValueChange={setPerson}>
          <MenuRadioItem value="">Team</MenuRadioItem>
          <MenuRadioItem value="me">Me</MenuRadioItem>
          {people.some(p => p.userId !== viewer.id) && <MenuSeparator />}
          {people.filter(p => p.userId !== viewer.id).map(p => <MenuRadioItem key={p.userId} value={p.userId}>{p.name}</MenuRadioItem>)}
        </MenuRadioGroup>
      </MenuContent>
    </Menu>}
  </ToolbarBand>;

  // Download (CSV) is a manager's: the raw rows of every line and person, access-logged. Everyone else reads the page.
  const download = viewer.admin && who === "team" && query ? <Menu>
    <MenuButton size="sm" label="Download" />
    <MenuContent align="end">
      <MenuItem asChild><a href={`/api/reports/export.csv?${query}`} download>Incoming calls, every 15 minutes (CSV)</a></MenuItem>
      <MenuItem asChild><a href={`/api/reports/export.csv?${query}&section=outbound`} download>Calls made, by day and person (CSV)</a></MenuItem>
    </MenuContent>
  </Menu> : null;
  const stamp = fresh ? <SyncState tone={stale ? "error" : "live"} icon={stale ? <Icon name="clock" size={14} /> : undefined}>{fresh.text}</SyncState> : null;
  const description = r ? describe(r, who, named) : who === "me" ? "How your calls went." : "How the team’s calls went.";
  const frame = (band: ReactNode, body: ReactNode) => <Page composition="overview" title={title} description={description} state={stamp}
    actions={download} band={<>{toolbar}{band}</>}><div className={styles.body}>{body}</div></Page>;

  if (state.error) {
    const e = state.error;
    if (e.status === 404 && person) return frame(null, <NotFoundState title="That person isn’t here"
      message="They may have been removed from Phone. Choose someone else under Showing, or go back to the team." back={{ href: "/reports", label: "Back to the team" }} />);
    return frame(null, <LoadFailed title="Statistics didn’t load" message={problem(e)} onRetry={e.status === 401 || e.status === 403 ? undefined : () => setRevision(v => v + 1)} />);
  }
  if (query === null) return frame(null, <EmptyState moment="waiting" title="Choose the dates" hint="Pick the first and last day above, then Show." />);
  if (!r) return frame(<div aria-hidden><SkeletonTiles count={4} /></div>, <Loading label="Loading statistics"><div className={styles.board}>
    {[0, 1].map(i => <div key={i} className="fx-card"><CardBody><FluidChartSkeleton form={i ? "bars" : "columns"} /></CardBody></div>)}</div></Loading>);

  return frame(<div data-stale={stale || undefined} className={styles.summary}>{r.kind === "team" ? <TeamTiles r={r} view={view} /> : <PersonTiles r={r} view={view} self={who === "me"} />}</div>,
    <div className={styles.board} data-stale={stale || undefined}>
      {r.kind === "team" ? <TeamSections r={r} view={view} onPerson={setPerson} /> : <PersonSections r={r} view={view} self={who === "me"} />}
    </div>);
}

function problem(e: { status: number; reason?: string }) {
  if (e.status === 0) return "The server could not be reached. Check your connection, then try again.";
  if (e.status === 401) return <>Your session ended. <a href="/login?next=/reports">Sign in again</a> to see your statistics.</>;
  if (e.reason === "own_figures_only") return "You can see your own statistics only. Choose Me, or ask your team lead.";
  if (e.reason === "zone_refused") return "The centre’s time zone can’t be counted for these dates. Choose other dates.";
  if (e.status === 400) return "Those dates can’t be shown. Choose a range of at most 400 days, the first day before the last.";
  return "Something went wrong reading the figures. Try again in a moment.";
}

function describe(r: Body, who: "me" | "one" | "team", name: string) {
  const whose = who === "me" ? "Your calls" : who === "one" ? `${name}’s calls` : "The team’s calls";
  const w = r.window;
  const when = w.range === "today" ? `today, ${longDate(w.from)}` : w.range === "yesterday" ? `yesterday, ${longDate(w.from)}`
    : w.from === w.to ? longDate(w.from, true) : `${shortDate(w.from)} to ${shortDate(w.to)}`;
  return `${whose} ${when}, in the centre’s time.`;
}

function thresholds(r: Report) {
  const source = r.definitions.versions.length ? r.definitions.versions : r.scope.queues;
  return { within: withinWords(source.map(v => v.slThresholdSeconds)), short: withinWords(source.map(v => v.shortAbandonSeconds)) };
}
const answeredOf = (r: Report) => Math.max(0, r.contacts.total - r.missed.total - (r.contacts.byOutcome.unclassified ?? 0));

function TeamTiles({ r, view }: { r: TeamBody; view: View }) {
  const t = r.totals, when = periodWords(view.period), inTime = thresholds(r).within;
  return <Tiles label="The team at a glance" pairs>
    <Figure lead name="Calls answered" value={answeredOf(r)} unit="calls" href={callsHref(view, { outcome: "answered", direction: "inbound" })}
      detail={`Incoming calls an agent took ${when}.`} />
    <Figure name="Missed calls" value={r.missed.total} href={callsHref(view, { outcome: "missed", direction: "inbound" })}
      detail="Nobody took them: the caller hung up, left a voicemail or rang when closed." />
    <Figure name="Answered in time" value={t.serviceLevel.den ? t.slMet : DASH} unit={t.serviceLevel.den ? `of ${t.serviceLevel.den}` : undefined}
      href={callsHref(view, { outcome: "answered", direction: "inbound" })}
      detail={t.serviceLevel.den ? `Callers answered within ${inTime} of waiting.` : "No caller has waited in a queue yet."} />
    <Figure name="Average wait" value={clock(t.asa.ms)} href={callsHref(view, { direction: "inbound" })}
      detail={t.asa.ms === null ? "No caller has been answered from a queue yet." : "How long a caller waited before an agent answered."} />
  </Tiles>;
}

function PersonTiles({ r, view, self }: { r: PersonBody; view: View; self: boolean }) {
  const f = r.figures, o = r.outbound.totals;
  return <Tiles label={self ? "Your figures at a glance" : `${r.person.name}’s figures at a glance`} pairs>
    <Figure lead name={self ? "Calls I took" : "Calls taken"} value={f.calls} unit="calls" href={callsHref(view, { outcome: "answered" })}
      detail="Every call answered, incoming or made." />
    <Figure name="Time on calls" value={f.talk.timed ? spent(f.talk.ms) : DASH} href={callsHref(view, { outcome: "answered" })}
      detail={f.talk.untimed ? `Talking, not on hold. ${plural(f.talk.untimed, "call")} could not be timed.` : "Talking, not counting time on hold."} />
    <Figure name={self ? "Calls I made" : "Calls made"} value={o.dials} href={callsHref(view, { direction: "outbound" })}
      detail={o.dials ? `${o.connects} answered, ${o.contacts} reached the person.` : "Calls dialled from here."} />
    <Figure name="Callbacks done" value={f.cleared} detail="Missed calls, voicemails and callbacks marked done." />
  </Tiles>;
}

function Card({ id, title, how, children, aside }: { id: string; title: string; how?: ReactNode; children: ReactNode; aside?: ReactNode }) {
  return <section className="fx-card" aria-labelledby={id}>
    <CardHeader title={<span id={id}>{title}</span>} aside={aside} />
    <CardBody>{children}{how && <p className={styles.how}>{how}</p>}</CardBody>
  </section>;
}

function Columns({ label, rows }: { label: string; rows: { label: string; value: number }[] }) {
  return <FluidColumns label={label} integer format={v => String(v)} legend={[{ key: "calls", label: "Calls", tone: "accent" }]}
    groups={rows.map(x => ({ label: x.label, bars: [{ key: "calls", value: x.value, tone: "accent" }] }))} />;
}

function endings(r: Report, view: View) {
  const by = r.contacts.byOutcome, n = (k: string) => by[k] ?? 0;
  const row = (label: string, value: number, outcome?: string) => ({ label, value, href: outcome ? callsHref(view, { outcome, direction: "inbound" }) : undefined });
  return [row("Answered", answeredOf(r), "answered"), row("Hung up while waiting", n("abandoned"), "abandoned"), row("Went to voicemail", n("voicemail"), "voicemail"),
    row("Outside opening hours", n("closed-hours"), "closed-hours"), row("Waited too long, nobody free", n("timed-out"), "timed-out"),
    row("Nobody was taking calls", n("rejected"), "rejected"), row("Ended before the reason was known", n("unserved-unknown"), "unserved-unknown"),
    row("Still being sorted", n("unclassified"))].filter(x => x.value > 0);
}

function TeamSections({ r, view, onPerson }: { r: TeamBody; view: View; onPerson: (id: string) => void }) {
  const when = periodWords(view.period), t = r.totals, th = thresholds(r), oneDay = r.window.days === 1;
  const hours = r.slots?.some(s => s.inHours === false);
  const ring = oneDay && r.slots ? hourly(r.slots.map(s => ({ start: s.start, value: s.arrivals, open: hours ? s.inHours : null })), r.zone)
    : r.days.map(d => ({ label: dayLabel(d.date, r.days.length > 14), value: d.arrivals }));
  return <>
    <SectionHead title="Incoming calls" />
    <Card id="stats-ring" title="When do callers ring?" how={r.arrivals.total ? `Every incoming call, by the ${oneDay ? "hour" : "day"} it rang${
      r.arrivals.outOfHours ? `. ${plural(r.arrivals.outOfHours, "call")} came outside opening hours` : ""}.` : undefined}>
      {r.arrivals.total ? <Columns label={`Incoming calls by ${oneDay ? "hour" : "day"} ${when}`} rows={ring} />
        : <EmptyState bare title={`No calls came in ${when}`} hint="Incoming calls appear here by the hour they rang." />}
    </Card>
    <div className={styles.pair}>
      <Card id="stats-ended" title="What happened to incoming calls?" how={r.contacts.total ? "Every incoming call that ended, counted once by how it ended. Press a row for those calls." : undefined}>
        <FluidBarList share rows={endings(r, view)} emptyLabel={<EmptyState bare title={`No incoming calls ended ${when}`} hint="Each call shows here once it ends." />} />
      </Card>
      <Card id="stats-wait" title="How long do callers wait?" how={t.entered ? "Counted for callers who waited in a queue for an agent." : undefined}>
        {t.entered ? <FiguresBand label="Waiting" pairs>
          <Figure name="Longest wait" value={clock(t.longestWait.ms)} detail="Any caller, answered or not" />
          <Figure name="Wait before hanging up" value={clock(t.avgAbandon.ms)} detail="On average, for callers who gave up" />
          <Figure name="Hung up straight away" value={t.short} unit="callers" detail={`Within ${th.short}: not counted as waiting`} />
        </FiguresBand> : <EmptyState bare title={`Nobody waited ${when}`} hint="Waits appear once callers queue for an agent." />}
      </Card>
    </div>
    {r.outbound && <Made o={r.outbound} view={view} who="team" />}
    <ByPerson r={r} view={view} onPerson={onPerson} />
    {r.scope.lines.length > 1 && <ByScope title="By number" head="Number" rows={r.perLine.map(l => ({ key: l.numberId, name: l.label, f: l.figures }))} within={th.within} when={when} />}
    {r.scope.queues.length > 1 && <ByScope title="By queue" head="Queue" rows={r.perQueue.map(q => ({ key: q.queueId, name: q.name, f: q.figures }))} within={th.within} when={when} />}
  </>;
}

function PersonSections({ r, view, self }: { r: PersonBody; view: View; self: boolean }) {
  const when = periodWords(view.period), f = r.figures, oneDay = r.window.days === 1;
  const rows = oneDay && r.slots ? hourly(r.slots.map(s => ({ start: s.start, value: s.calls })), r.zone)
    : r.days.map(d => ({ label: dayLabel(d.date, r.days.length > 14), value: d.calls }));
  const you = self ? "you" : r.person.name;
  return <>
    <Card id="stats-mine" title={self ? "When did I take calls?" : `When did ${r.person.name} take calls?`}
      how={f.calls ? `Calls ${you} took, by the ${oneDay ? "hour" : "day"} ${self ? "you" : "they"} finished them.` : undefined}>
      {f.calls ? <Columns label={`Calls taken by ${oneDay ? "hour" : "day"} ${when}`} rows={rows} />
        : <EmptyState bare title={`No calls taken ${when}`} hint={self ? "Calls you answer or make appear here. Go available on the Phone page to take calls." : "Calls they answer or make appear here."}
          action={self ? <Link href="/console" standalone>Open Phone</Link> : undefined} />}
    </Card>
    {f.calls > 0 && <Card id="stats-time" title={self ? "Where did my time go?" : "Where did their time go?"} how="Totals over the period. An average call is talking time divided by the calls that could be timed.">
      <FiguresBand label="Time" pairs>
        <Figure name="Average call" value={f.talk.timed ? clock(f.talk.ms / f.talk.timed) : DASH} detail="Talking time per call" />
        <Figure name="On hold" value={f.talk.timed ? spent(f.hold.ms) : DASH} detail="Callers waiting on hold" />
        <Figure name="After calls" value={f.wrap.n ? spent(f.wrap.ms) : DASH} detail="Writing notes and outcome" />
      </FiguresBand>
    </Card>}
    <Made o={r.outbound} view={view} who={self ? "me" : r.person.name} />
  </>;
}

const NOT_PLACED: Record<string, string> = {
  "outbound-off": "Calling out was switched off", "agent-not-joined": "The agent’s phone never connected", "agent-hung-up": "The agent hung up before it rang",
  "agent-left": "The agent left before it rang", "room-ended": "The call ended before it was dialled",
  "not-sent": "The phone provider didn’t send it", rate_unavailable: "The price of calling there wasn’t known", concurrency: "Too many calls at once",
  daily_limit: "The day’s limit of calls was reached", budget: "The spending limit was reached",
};

function Made({ o, view, who }: { o: OutboundReport; view: View; who: "team" | "me" | string }) {
  const t = o.totals, when = periodWords(view.period);
  const title = who === "team" ? "Calls we made" : who === "me" ? "Calls I made" : `Calls ${who} made`;
  const notAnswered = [["Nobody answered", t.results.noAnswer], ["The line was busy", t.results.busy], ["The number doesn’t exist", t.results.invalid],
    ["The call failed", t.results.failed], ["Hung up while it rang", t.results.cancelled], ["Answered after the agent had left", t.results.abandoned],
    ["Still ringing", t.results.open]] as const;
  return <>
    <SectionHead title={title} />
    {t.dials === 0 && t.notDialled === 0 ? <div className="fx-card"><CardBody><EmptyState bare title={`No calls made ${when}`}
      hint="Calls your team dials appear here: how many were answered and how many reached the person."
      action={<Link href="/console" standalone>Make a call</Link>} /></CardBody></div> : <>
      <div className="fx-card"><CardBody>
        <FiguresBand label={title}>
          <Figure name="Made" value={t.dials} href={callsHref(view, { direction: "outbound" })} detail="Calls dialled" />
          <Figure name="Answered" value={t.connects} detail={`${percent(t.connects, t.dials)} of calls made, by a person or a machine`} />
          <Figure name="Reached the person" value={t.contacts} detail={`${percent(t.contacts, t.dials)} of calls made, by the outcome chosen after the call`} />
        </FiguresBand>
        <p className={styles.how}>“Reached the person” leaves out voicemail machines and wrong numbers.</p>
      </CardBody></div>
      <div className={styles.pair}>
        <Card id="made-ended" title="How did answered calls end?" how={o.outcomes.length ? "By the outcome chosen after each answered call." : undefined}>
          <FluidBarList rows={o.outcomes.map(x => ({ label: x.noWrapup ? "No outcome chosen yet" : outcomeLabel(x.outcome), value: x.connects, tone: x.noWrapup ? "neutral" : "accent" }))}
            emptyLabel={<EmptyState bare title="No answered calls yet" hint="Once a call is answered and its outcome chosen, it counts here." />} />
        </Card>
        <Card id="made-missed" title="Why didn’t calls get through?" how={t.notDialled || t.dials > t.connects ? "Calls that were not placed, and placed calls nobody took." : undefined}>
          <FluidBarList rows={[...o.notDialled.reasons.map(x => ({ label: `Not placed: ${(NOT_PLACED[x.reason] ?? "Blocked by the calling rules").replace(/^./, c => c.toLowerCase())}`, value: x.calls, tone: "neutral" })),
            ...notAnswered.map(([label, value]) => ({ label, value }))].filter(x => x.value > 0)}
            emptyLabel={<EmptyState bare title="Every call got through" hint="Calls that were not placed, or not answered, show here with the reason." />} />
        </Card>
      </div>
      {o.byCampaign.length > 1 && <div className="fx-card"><CardHeader title="By call list" /><Table caption={`${title}, by call list`}>
        <THead><Tr><Th>Call list</Th><Th numeric>Made</Th><Th numeric>Answered</Th><Th numeric>Reached the person</Th></Tr></THead>
        <TBody>{o.byCampaign.map(c => <Tr key={c.campaignId || "none"}><Th scope="row">{c.campaignId ? c.name : "Not from a call list"}</Th>
          <Td numeric>{c.figures.dials}</Td><Td numeric>{c.figures.connects}</Td><Td numeric>{c.figures.contacts}</Td></Tr>)}</TBody>
      </Table></div>}
    </>}
  </>;
}

/** Listed by name, never ranked or coloured by result. */
function ByPerson({ r, view, onPerson }: { r: TeamBody; view: View; onPerson: (id: string) => void }) {
  const made = new Map((r.outbound?.byAgent ?? []).map(a => [a.userId, a]));
  const ids = [...new Set([...r.agents.map(a => a.userId), ...made.keys()])];
  const rows = ids.map(id => ({ id, a: r.agents.find(x => x.userId === id), m: made.get(id) }))
    .map(x => ({ ...x, name: x.a?.name ?? x.m?.name ?? "Former user" })).sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
  return <>
    <SectionHead title="By person" aside="Listed by name. Press a name to see their own statistics." />
    <div className="fx-card">{rows.length ? <Table caption={`Each person’s calls ${periodWords(view.period)}`}>
      <THead><Tr><Th>Person</Th><Th numeric>Calls taken</Th><Th numeric>Time on calls</Th><Th numeric>Average call</Th><Th numeric>Calls made</Th><Th numeric>Callbacks done</Th></Tr></THead>
      <TBody>{rows.map(({ id, a, m, name }) => <Tr key={id}>
        <Th scope="row"><Link href={`/reports?person=${encodeURIComponent(id)}`} onClick={event => { event.preventDefault(); onPerson(id); window.scrollTo({ top: 0 }); }}>
          <Person name={name} size="xs" hue={hueFor(id)} /></Link></Th>
        <Td numeric>{a?.calls ?? 0}</Td><Td numeric>{a?.talk.timed ? spent(a.talk.ms) : DASH}</Td>
        <Td numeric>{a?.talk.timed ? clock(a.talk.ms / a.talk.timed) : DASH}</Td><Td numeric>{m?.figures.dials ?? 0}</Td><Td numeric>{a?.cleared ?? 0}</Td>
      </Tr>)}</TBody>
    </Table> : <CardBody><EmptyState bare title={`Nobody was on a call ${periodWords(view.period)}`} hint="Each person’s calls appear here once they take or make one." /></CardBody>}</div>
  </>;
}

function ByScope({ title, head, rows, within, when }: { title: string; head: string; rows: { key: string; name: string; f: Report["totals"] }[]; within: string; when: string }) {
  return <>
    <SectionHead title={title} aside={`Callers who waited in a queue ${when}. Answered in time is within ${within}.`} />
    <div className="fx-card">{rows.length ? <Table caption={`Incoming calls ${title.toLowerCase()}`}>
      <THead><Tr><Th>{head}</Th><Th numeric>Answered</Th><Th numeric>Hung up while waiting</Th><Th numeric>Answered in time</Th><Th numeric>Average wait</Th></Tr></THead>
      <TBody>{rows.map(({ key, name, f }) => <Tr key={key}><Th scope="row">{name}</Th><Td numeric>{f.answered}</Td><Td numeric>{f.abandoned}</Td>
        <Td numeric>{percent(f.slMet, f.serviceLevel.den)}</Td><Td numeric>{clock(f.asa.ms)}</Td></Tr>)}</TBody>
    </Table> : <CardBody><EmptyState bare title={`No caller waited ${when}`} hint="Each number’s and queue’s calls appear here." /></CardBody>}</div>
  </>;
}
