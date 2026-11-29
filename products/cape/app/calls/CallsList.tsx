"use client";

import NextLink from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Person } from "@/packages/brand/react/Avatar";
import { PartsBar } from "@/packages/brand/react/Charts";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { PageHeader } from "@/packages/brand/react/feedback";
import { Figure, FiguresBand } from "@/packages/brand/react/Figures";
import { FilterMenu, Segmented } from "@/packages/brand/react/Filter";
import { HeadBand, ScopeLine, SyncState } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { Dot } from "@/packages/brand/react/Marks";
import { Meter } from "@/packages/brand/react/Notice";
import { IdentCell, Table, TableEmpty, TableSkeleton, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { EmptyState, LoadFailed } from "../components/States";
import { useCalls } from "./useCalls";
import { type CallSummary, durationLabel } from "./types";
import { callerHref, callerWord } from "./caller-links";
import { CALL_LOAD_LIMIT, callResult, filterCalls, filtersFromSearch, lineup, noFilters, OUTCOME_FILTERS, type CallFilters, type CallResult, type Direction, type Period } from "./call-filters";
import { OutcomeChip, RecordingChips } from "./chips";
import FennecContact from "../components/FennecContact";
import styles from "./Calls.module.css";

const periods: { value: Period; label: string }[] = [{ value: "all", label: "All loaded" }, { value: "today", label: "Today" }, { value: "week", label: "This week" }];
/** Plan 03 P2: which way the calls went. Segmented needs a value for "both", so it is `both` here and `""` in the filter. */
const directions: { value: string; label: string }[] = [{ value: "both", label: "In and out" }, { value: "inbound", label: "In" }, { value: "outbound", label: "Out" }];
const COLUMNS = ["Started", "Number", "Line", "Agent", "Duration", "Outcome", "Recording"];

function startedParts(iso: string) {
  const date = new Date(iso);
  return {
    time: date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }),
    day: date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" }),
    // The year only when it isn't this one.
    mark: date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", ...(date.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}) }),
  };
}
/** Each result's words; a count is always said beside its mark. */
const RESULT_WORDS: Record<CallResult, string> = { live: "Live", answered: "Answered", missed: "Missed", unanswered: "We called, not answered", open: "No outcome" };
/** A row's mark: live is lit, a call that did not happen (missed, ours not answered) is a ring, the rest a plain dot. */
const resultDot = (result: CallResult) => result === "live" ? { tone: "success" as const } : result === "missed" ? { tone: "attention" as const, hollow: true }
  : result === "unanswered" ? { tone: "neutral" as const, hollow: true } : { tone: "neutral" as const };
const calls_ = (n: number) => n === 1 ? "call" : "calls";

export default function CallsList({ seesAll }: { seesAll: boolean }) {
  // Review F5 (M7): while a call on the list is live, the list reads itself again until it ends.
  const { data, error, status, retry } = useCalls<{ calls: CallSummary[]; zone?: string }>(`/api/calls?limit=${CALL_LOAD_LIMIT}`,
    d => d.calls.some(call => call.state === "live") ? 15_000 : null);
  const [filters, setFilters] = useState<CallFilters>(noFilters);
  // Stage 4b: a figure on Reports links here with its filters in the address (`?period=today&outcome=missed`).
  useEffect(() => { if (location.search) setFilters(filtersFromSearch(location.search)); }, []);
  // Today and this week are the centre's days (its reporting zone), the same boundary Reports uses (plan 02 P2).
  const zone = data?.zone;
  const calls = useMemo(() => data ? filterCalls(data.calls, filters, new Date(), zone) : [], [data, filters, zone]);
  // The figures are the outcome filter, so they count what the other filters leave, whatever outcome is chosen.
  const counted = useMemo(() => new Map(data ? lineup(filterCalls(data.calls, { ...filters, outcome: "" }, new Date(), zone)) : []), [data, filters, zone]);
  const otherZone = !!zone && zone !== Intl.DateTimeFormat().resolvedOptions().timeZone;
  const filtered = filters.period !== "all" || !!filters.outcome || filters.recording || !!filters.direction;
  const live = !!data?.calls.some(call => call.state === "live");
  // Each duration's meter is scaled to the longest call loaded, so a row reads against the whole list, not the filter.
  const longest = useMemo(() => Math.max(1, ...(data?.calls ?? []).map(call => call.durationMs ?? 0)), [data]);
  const set = (patch: Partial<CallFilters>) => setFilters(current => ({ ...current, ...patch }));
  const press = (outcome: string) => set({ outcome: filters.outcome === outcome ? "" : outcome });
  const count = (result: CallResult) => counted.get(result) ?? 0;
  const period = periods.find(p => p.value === filters.period)!.label;

  return <main className={styles.page}>
    <HeadBand maxWidth="1180px">
      <PageHeader title="Calls" description={seesAll ? "Recent calls across your centre, newest first." : "Calls you took, newest first."}
        actions={<Button size="sm" onClick={retry}><Icon name="refresh-cw" />Refresh calls</Button>} />
      <ScopeLine icon={<Icon name="headset" />} scope={seesAll ? "Every call in your centre" : "Your calls"}>
        {`, the latest ${CALL_LOAD_LIMIT} at most${live ? " · live, read again every 15 seconds while a call is live" : ""}`}
      </ScopeLine>
      {data && data.calls.length > 0 && <FiguresBand label={`Calls by result, ${period.toLowerCase()}`}>
        {count("live") > 0 && <Figure name={<Dot tone="success">Live</Dot>} value={count("live")} unit={calls_(count("live"))} detail="In progress now" />}
        <Figure name="Answered" value={count("answered")} unit={calls_(count("answered"))} detail="An agent took the call"
          pressed={filters.outcome === "answered"} onPress={() => press("answered")} />
        <Figure name="Missed" value={count("missed")} unit={calls_(count("missed"))} tone={count("missed") ? "attention" : "plain"}
          detail={count("missed") ? "Open callbacks are counted in the worklist" : "Every caller reached someone"} pressed={filters.outcome === "missed"} onPress={() => press("missed")} />
        <Figure name="We called, not answered" value={count("unanswered")} unit={calls_(count("unanswered"))} detail="Calls we placed that nobody picked up"
          pressed={filters.outcome === "unanswered"} onPress={() => press("unanswered")} />
      </FiguresBand>}
    </HeadBand>
    <div className="cape-page">
      {/* A refusal (403) or a lapsed session (401) is not fixed by reading again: said, without Try again. */}
      {error ? <LoadFailed message={error} onRetry={status === 401 || status === 403 ? undefined : retry} />
        : data && !data.calls.length ? <EmptyState title="No calls yet" hint="Calls appear here as soon as they start." action={<NextLink className={buttonClass()} href="/console">Open console</NextLink>} />
        : <Table caption="Recent calls" stack aria-busy={!data || undefined} toolbar={<ToolbarBand label="Filter calls">
          <Segmented label="Period" size="sm" options={periods} value={filters.period} onValueChange={value => set({ period: value as Period })} />
          <Segmented label="Direction" size="sm" options={directions} value={filters.direction || "both"} onValueChange={value => set({ direction: (value === "both" ? "" : value) as Direction })} />
          <FilterMenu size="sm" value={{ outcome: filters.outcome, recording: filters.recording ? "1" : "" }}
            onValueChange={next => set({ outcome: next.outcome ?? "", recording: next.recording === "1" })}
            facets={[{ name: "outcome", label: "Outcome", anyLabel: "Any outcome", options: OUTCOME_FILTERS.filter(([value]) => value).map(([value, label]) => ({ value, label })) },
              { name: "recording", label: "Recording", anyLabel: "Any", options: [{ value: "1", label: "Has a recording" }] }]} />
          {filtered && <Button size="sm" variant="ghost" onClick={() => setFilters(noFilters)}>Clear filters</Button>}
          {/* The shown calls by result, the count beside them. */}
          {data && <span className={styles.readings}>
            {calls.length > 0 && <PartsBar label="Shown calls by result" width={120} size="sm" tableView="hidden" showLegend={false} interactive={false}
              parts={lineup(calls).map(([result, n]) => ({ label: RESULT_WORDS[result], value: n }))} />}
            <span className="fx-toolbar-note" aria-live="polite">{filtered ? `${calls.length} of ${data.calls.length} loaded calls match` : `${data.calls.length} ${calls_(data.calls.length)}`}{data.calls.length >= CALL_LOAD_LIMIT ? ` · filters search the latest ${CALL_LOAD_LIMIT} only` : ""}{filters.period !== "all" && otherZone ? ` · days in ${zone}, the centre's time zone` : ""}</span>
          </span>}
        </ToolbarBand>}>
          <THead><Tr>{COLUMNS.map(label => <Th key={label}>{label}</Th>)}</Tr></THead>
          <TBody>{!data ? <TableSkeleton columns={7} rows={6} label="Loading calls" />
            : !calls.length ? <TableEmpty columns={7} filtered title="No calls match" hint="Nothing in the loaded calls fits these filters."
              action={<Button size="sm" onClick={() => setFilters(noFilters)}>Clear filters</Button>} />
            : calls.map(call => {
              const started = startedParts(call.startedAt), isLive = call.state === "live", result = callResult(call), out = call.direction === "outbound";
              return <Tr key={call.interactionId} data-live={isLive || undefined}>
                <Td><IdentCell title={<Dot {...resultDot(result)} data-result={result}><Link asChild><NextLink className={styles.rowLink} href={`/calls/${encodeURIComponent(call.interactionId)}`}>{started.time}<span className="fx-sr-only"> {started.day}</span></NextLink></Link></Dot>}
                  titleText={`${started.time}, ${started.day}`} sub={started.mark} /></Td>
                {/* Plan 03 P2: the other party — who called in, or the number we dialled — marked In or Out. */}
                <Td><IdentCell data-dir={call.direction ?? "inbound"} lead={<Icon name={out ? "phone-outgoing" : "phone-incoming"} />} title={out ? "Out" : "In"}
                  mono={!!call.callerNumber} sub={call.callerNumber
                    ? <Link asChild><NextLink href={callerHref(call.interactionId)} aria-label={`Caller history for ${call.callerNumber}`}>{call.callerNumber}</NextLink></Link>
                    : call.callerClass === undefined ? "—" : callerWord(call.callerClass)}
                  flags={<FennecContact contact={call.contact} compact />} /></Td>
                <Td><IdentCell title={call.numberLabel || "Unlabelled number"} sub={call.lineNumber ?? call.clientLabel} mono={!!call.lineNumber} /></Td>
                <Td>{call.agentName ? <Person name={call.agentName} size="xs" /> : <span className={styles.muted}>Unassigned</span>}</Td>
                <Td>{isLive ? <SyncState tone="live" />
                  : call.durationMs === null ? <span className={styles.muted}>—</span>
                  : <IdentCell title={<span className={styles.mono}>{durationLabel(call.durationMs)}</span>} titleText={durationLabel(call.durationMs)}
                    sub={<Meter label="Call duration" value={call.durationMs} max={longest} tone="accent" inline aria-valuetext={`${durationLabel(call.durationMs)}, against the longest call loaded`} />} />}</Td>
                <Td>{call.outcome ? <OutcomeChip outcome={call.outcome} label={call.outcomeLabel} /> : <span className={styles.muted}>{isLive ? "In progress" : "No outcome"}</span>}</Td>
                <Td><RecordingChips call={call} /></Td>
              </Tr>;
            })}</TBody>
        </Table>}
    </div>
  </main>;
}
