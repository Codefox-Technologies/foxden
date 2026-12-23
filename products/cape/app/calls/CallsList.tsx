"use client";

import NextLink from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { clampLimit, hrefWith } from "@codefox/shared/list/params.ts";
import { clockTime, dayLabel } from "@codefox/shared/format/index.ts";
import { Person } from "@/packages/brand/react/Avatar";
import { Button } from "@/packages/brand/react/controls";
import { DateRangePicker } from "@/packages/brand/react/DateField";
import { Figure, FiguresBand } from "@/packages/brand/react/Figures";
import { FilterMenu } from "@/packages/brand/react/Filter";
import { SyncState } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { ReaderTimeline } from "@/packages/brand/react/ReaderTimeline";
import { ViewFrame, ViewPane, ViewSwitch } from "@/packages/brand/react/ViewSwitch";
import { SearchInput } from "@/packages/brand/react/inputs";
import { Pagination } from "@/packages/brand/react/Navigation";
import { Skeleton, SkeletonRows } from "@/packages/brand/react/Skeleton";
import { IdentCell, Table, TableEmpty, TableSkeleton, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { callFilterParams, isFiltered, parseCallFilters, type CallFilters, type CallPeriod } from "@/lib/calls/list-filters";
import { callerNameFrom } from "@/lib/fennec/contact-view";
import { Page } from "../components/Page";
import { EmptyState, LoadFailed } from "../components/States";
import FennecContact from "../components/FennecContact";
import { CallButton } from "../components/CallButton";
import { ContactName } from "../contacts/ContactName";
import { useCalls } from "./useCalls";
import { type CallSummary, durationLabel } from "./types";
import { callerWord } from "./caller-links";
import { RESULT_OPTIONS } from "./results";
import { ResultChip } from "./chips";
import styles from "./Calls.module.css";

const PAGE_SIZE = 50;
type ListAnswer = { calls: CallSummary[]; total: number; counts: { answered: number; missed: number; unanswered: number; live: number };
  page: number; limit: number; zone: string; agents?: { id: string; name: string }[] };

const PERIOD_OPTIONS: { value: CallPeriod; label: string }[] = [{ value: "today", label: "Today" }, { value: "yesterday", label: "Yesterday" },
  { value: "week", label: "This week" }, { value: "last-week", label: "Last week" }, { value: "month", label: "This month" }, { value: "custom", label: "Custom dates" }];
const PERIOD_WORDS: Record<CallPeriod, string> = { today: "today", yesterday: "yesterday", week: "this week", "last-week": "last week", month: "this month", custom: "in these dates" };
const calls_ = (n: number) => `${n.toLocaleString("en-GB")} ${n === 1 ? "call" : "calls"}`;
const unit = (n: number | undefined) => n === undefined ? undefined : n === 1 ? "call" : "calls";

const when = (iso: string) => ({ time: clockTime(iso), day: dayLabel(iso) });

/** A Save contact dialog opened from a row is drawn in a portal, but React still bubbles its clicks to the row: kept there. */
const keepInCell = (event: React.MouseEvent) => { if (!event.currentTarget.contains(event.target as Node)) event.stopPropagation(); };

function Who({ call }: { call: CallSummary }) {
  const number = call.callerNumber;
  if (!number) return <IdentCell title={callerWord(call.callerClass ?? null)} titleText={callerWord(call.callerClass ?? null)} />;
  const saved = call.savedContact ?? null;
  const name = callerNameFrom(call.contact, saved), known = call.contact?.people.length === 1;
  return <IdentCell title={saved || !call.contact?.people.length
      ? <span onClick={keepInCell}><ContactName number={number} lookup={{ [number]: saved && { ...saved, name: name! } }} clientId={call.clientId} /></span>
      : name ?? <span className={styles.mono}>{number}</span>}
    titleText={name ?? number} sub={name ? <span className={styles.mono}>{number}</span> : undefined}
    flags={<FennecContact contact={call.contact} compact named={known} />} />;
}

function Marks({ call }: { call: CallSummary }) {
  const recorded = !!call.recording && call.recording.importState !== "deleted-by-retention";
  const marks = ([recorded && { icon: "disc-3", word: "Recording" }, call.voicemail && { icon: "mic", word: "Voicemail" },
    call.note && { icon: "notebook-pen", word: "Note" }].filter(Boolean)) as { icon: "disc-3" | "mic" | "notebook-pen"; word: string }[];
  if (!marks.length) return <span className="fx-sr-only">Nothing attached</span>;
  return <span className={styles.marks}>{marks.map(m => <span key={m.word} className={styles.mark} title={m.word}><Icon name={m.icon} size={14} /><span className="fx-sr-only">{m.word}</span></span>)}</span>;
}

export default function CallsList({ seesAll }: { seesAll: boolean }) {
  const router = useRouter();
  const search = useSearchParams();
  const filters = useMemo(() => parseCallFilters(new URLSearchParams(search.toString())), [search]);
  const page = clampLimit(search.get("page"), { fallback: 1, max: 100_000 });
  const { data, error, status, retry, loading } = useCalls<ListAnswer>(hrefWith("/api/calls", { ...callFilterParams(filters), page: page > 1 ? page : undefined, limit: PAGE_SIZE }),
    d => d.calls.some(call => call.state === "live") ? 15_000 : null, { keep: true });
  const listHref = (next: CallFilters, nextPage?: number) => hrefWith("/calls", { ...callFilterParams(next), page: nextPage && nextPage > 1 ? nextPage : undefined });
  const go = (next: CallFilters) => router.replace(listHref(next), { scroll: false });
  const set = (patch: Partial<CallFilters>) => go({ ...filters, ...patch });

  const [typed, setTyped] = useState(filters.query ?? "");
  useEffect(() => { setTyped(filters.query ?? ""); }, [filters.query]);
  useEffect(() => {
    if (typed.trim() === (filters.query ?? "")) return;
    const timer = setTimeout(() => set({ query: typed.trim() || undefined }), 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed]);

  const filtered = isFiltered(filters);
  const counts = data?.counts;
  const total = data?.total ?? 0;
  const period = filters.period ? PERIOD_WORDS[filters.period] : null;
  const press = (outcome: string) => set({ outcome: filters.outcome === outcome ? undefined : outcome });
  const agents = data?.agents ?? [];
  const facets = [
    { name: "period", label: "When", anyLabel: "Any time", options: PERIOD_OPTIONS },
    { name: "direction", label: "Direction", anyLabel: "Both", options: [{ value: "inbound", label: "Incoming" }, { value: "outbound", label: "Outgoing" }] },
    { name: "outcome", label: "Result", anyLabel: "Any result", options: RESULT_OPTIONS.map(o => ({ ...o })) },
    ...(seesAll && agents.length ? [{ name: "agent", label: "Who took it", anyLabel: "Anyone", options: agents.map(a => ({ value: a.id, label: a.name })) }] : []),
    { name: "has", label: "With", anyLabel: "Anything", multiple: true,
      options: [{ value: "recording", label: "With a recording" }, { value: "voicemail", label: "With a voicemail" }, { value: "note", label: "With a note" }] },
  ];
  const facetValue = { period: filters.period ?? "", direction: filters.direction ?? "", outcome: filters.outcome ?? "", agent: filters.agent ?? "",
    has: (["recording", "voicemail", "note"] as const).filter(k => filters[k]).join(",") };
  const onFacets = (next: Record<string, string>) => {
    const has = new Set((next.has ?? "").split(",").filter(Boolean));
    const p = (next.period || undefined) as CallPeriod | undefined;
    go({ query: filters.query, period: p, ...(p === "custom" ? { from: filters.from, to: filters.to } : {}),
      direction: (next.direction || undefined) as CallFilters["direction"], outcome: next.outcome || undefined, agent: next.agent || undefined,
      recording: has.has("recording"), voicemail: has.has("voicemail"), note: has.has("note") });
  };
  const columns = ["When", "Who", "Direction", "Result", "Length", ...(seesAll ? ["Agent"] : []), "With", "Call back"];
  const from = (page - 1) * PAGE_SIZE;
  const wait = <Skeleton width={40} height={28} />;

  const figures = <FiguresBand pairs label={`Calls by result${period ? `, ${period}` : ""}`}>
    {counts && counts.live > 0 && <Figure name="On a call now" value={counts.live} unit={unit(counts.live)} detail="Still going"
      pressed={filters.outcome === "live"} onPress={() => press("live")} />}
    <Figure name="Answered" value={counts ? counts.answered : wait} unit={unit(counts?.answered)}
      detail="Someone took the call" pressed={filters.outcome === "answered"} onPress={() => press("answered")} />
    <Figure name="Missed" value={counts ? counts.missed : wait} unit={unit(counts?.missed)} tone={counts?.missed ? "attention" : "plain"}
      detail="Nobody answered: they hung up, left a voicemail or rang while closed" pressed={filters.outcome === "missed"} onPress={() => press("missed")} />
    <Figure name="No answer" value={counts ? counts.unanswered : wait} unit={unit(counts?.unanswered)}
      detail="Calls we made that nobody picked up" pressed={filters.outcome === "unanswered"} onPress={() => press("unanswered")} />
  </FiguresBand>;

  const description = !data ? (error ? undefined : <Skeleton width={260} height={15} style={{ maxWidth: "100%", display: "inline-block", verticalAlign: "middle" }} />)
    : filtered ? (total ? `${calls_(total)} match${total === 1 ? "es" : ""} these filters.` : "No calls match these filters.")
    : !total ? undefined : seesAll ? `${calls_(total)} across your centre, newest first.` : `${calls_(total)} you took or made, newest first.`;

  const toolbar = <ToolbarBand label="Find calls">
    <SearchInput className="fx-toolbar-grow" size="sm" aria-label="Search calls by name or number" placeholder="Search by name or number" value={typed} onValueChange={setTyped}
      loading={loading && !!filters.query} data-fx-search />
    <FilterMenu size="sm" facets={facets} value={facetValue} onValueChange={onFacets} onClear={() => go({})} />
    {filters.period === "custom" && <DateRangePicker size="sm" label="Calls between" value={{ from: filters.from, to: filters.to }} presets={[]}
      onValueChange={range => { if (range.from && range.to) set({ period: "custom", from: range.from, to: range.to }); }} />}
    {filtered && <Button size="sm" variant="ghost" onClick={() => go({})}>Clear filters</Button>}
    <ViewSwitch />
  </ToolbarBand>;

  const pager = data && total > PAGE_SIZE ? <Pagination from={Math.min(from + 1, total)} to={Math.min(from + data.calls.length, total)} total={total}
            prevHref={page > 1 ? listHref(filters, page - 1) : null} nextHref={from + data.calls.length < total ? listHref(filters, page + 1) : null}
            onClickCapture={event => {
              const link = (event.target as Element).closest<HTMLAnchorElement>("a[href]");
              if (!link || event.metaKey || event.ctrlKey) return;
              event.preventDefault(); router.push(link.getAttribute("href")!);
            }} /> : undefined;

  const callBack = (call: CallSummary) => <CallButton number={call.callerNumber} name={callerNameFrom(call.contact, call.savedContact) ?? call.callerNumber} clientId={call.clientId}
    purpose={call.direction === "outbound" ? "service" : "reply"} label={call.direction === "outbound" ? "Call again" : "Call back"} variant="ghost" />;

  const timeline = <ReaderTimeline order="descending" groupBy="day" aria-busy={loading || undefined} filters={toolbar}
    empty={!data ? <SkeletonRows rows={6} /> : total ? "This page is past the end. Go back to its first page."
      : `No call ${filters.query ? `with “${filters.query}” in its name or number ` : ""}fits these filters. Change a filter or clear them all.`}
    events={(data?.calls ?? []).map(call => {
      const isLive = call.state === "live", out = call.direction === "outbound";
      const href = `/calls/${encodeURIComponent(call.interactionId)}`;
      const name = callerNameFrom(call.contact, call.savedContact) ?? call.callerNumber ?? callerWord(call.callerClass ?? null);
      return { key: call.interactionId, at: call.startedAt, by: seesAll && call.agentName ? call.agentName : undefined,
        title: <Link asChild><NextLink href={href}>{name}</NextLink></Link>,
        children: <span className={styles.eventLine}>
          <span className={styles.direction}><Icon name={out ? "phone-outgoing" : "phone-incoming"} size={14} />{out ? "Outgoing" : "Incoming"}</span>
          {isLive ? <SyncState tone="live" /> : <ResultChip call={call} />}
          {isLive ? <span className={styles.muted}>Still going</span> : <span className={styles.mono}>{durationLabel(call.durationMs)}</span>}
          <Marks call={call} />
          {callBack(call)}
        </span> };
    })} />;

  return <Page title="Calls" description={description} className={styles.page}
    band={!(error && !data) && !(data && !data.total && !filtered) ? figures : undefined}>
    {/* A refusal (403) or a lapsed session (401) is not fixed by reading again: said, without Try again. */}
    {error && !data ? <LoadFailed title="Calls didn’t load" message={error} onRetry={status === 401 || status === 403 ? undefined : retry} />
      : data && !data.total && !filtered ? <EmptyState title="No calls yet" hint={seesAll ? "Every call your centre takes or makes will be listed here, newest first, with its recording and notes."
          : "Calls you take or make will be listed here, newest first, with their recordings and your notes."}
        action={<NextLink className="fx-btn fx-btn-primary" href="/console"><Icon name="phone-outgoing" />Make a call</NextLink>} />
      : <ViewFrame storageKey="cape.calls.view" defaultView="table"><div className={styles.stack}>
        {error && <LoadFailed bare title="These calls didn’t refresh" message={error} onRetry={retry} />}
        <ViewPane view="timeline">{timeline}{pager}</ViewPane>
        <ViewPane view="table">
        <Table caption={`Calls${filtered ? ", filtered" : ""}`} stack="line" aria-busy={loading || undefined} toolbar={toolbar}
          footer={pager}>
          <THead><Tr>{columns.map(label => label === "Call back" ? <Th key={label}><span className="fx-sr-only">{label}</span></Th> : <Th key={label}>{label}</Th>)}</Tr></THead>
          <TBody>{!data ? <TableSkeleton columns={columns.length} rows={8} label="Loading calls" />
            : !data.calls.length ? <TableEmpty columns={columns.length} filtered title={total ? "This page is past the end" : "No calls match"}
              hint={total ? "The list is shorter than this page. Go back to its first page." : `No call ${filters.query ? `with “${filters.query}” in its name or number ` : ""}fits these filters. Change a filter or clear them all.`}
              action={total ? <Button size="sm" onClick={() => go(filters)}>First page</Button> : <Button size="sm" onClick={() => go({})}>Clear filters</Button>} />
            : data.calls.map(call => {
              const at = when(call.startedAt), isLive = call.state === "live", out = call.direction === "outbound";
              const href = `/calls/${encodeURIComponent(call.interactionId)}`;
              return <Tr key={call.interactionId} href={href} data-live={isLive || undefined}>
                <Td><IdentCell title={<NextLink className={styles.rowLink} href={href}>{at.time}<span className="fx-sr-only">, {at.day}</span></NextLink>}
                  titleText={`${at.time}, ${at.day}`} sub={at.day} /></Td>
                <Td><Who call={call} /></Td>
                <Td><span className={styles.direction}><Icon name={out ? "phone-outgoing" : "phone-incoming"} size={14} />{out ? "Outgoing" : "Incoming"}</span></Td>
                <Td>{isLive ? <SyncState tone="live" /> : <ResultChip call={call} />}</Td>
                <Td>{isLive ? <span className={styles.muted}>Still going</span> : <span className={styles.mono}>{durationLabel(call.durationMs)}</span>}</Td>
                {seesAll && <Td>{call.agentName ? <Person name={call.agentName} size="xs" /> : <span className={styles.muted}>Nobody</span>}</Td>}
                <Td><Marks call={call} /></Td>
                <Td align="end">{callBack(call)}</Td>
              </Tr>;
            })}</TBody>
        </Table>
        </ViewPane>
      </div></ViewFrame>}
  </Page>;
}
