import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import Link from "next/link";
import { CalendarClock, Grid3x3, ListFilter, Phone, PhoneCall, PhoneOff, UsersRound } from "lucide-react";
import { db } from "@/db/client";
import { businessWallClock, inBusinessWeek, isBusinessDay } from "@/common/business-days";
import { weekStartOf } from "@/common/week-start";
import { businessWeek, features } from "@/config/env";
import { callActivity, recentCalls } from "@/modules/reporting/service";
import { outboundCalls } from "@/modules/reporting/outbound-calls";
import { outreachBookings } from "@/modules/reporting/outreach";
import { callRhythm } from "@/modules/reporting/period-views";
import { listCallTargets } from "@/modules/targets/service";
import { Card, NoValue, timeAgo } from "@/components/ui";
import { EmptyState } from "@brand/react/feedback";
import { formatDuration } from "@codefox/shared/format";
import { FilterForm } from "@/components/filter-form";
import { Avatar } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { PagerLinks } from "@/components/pager-links";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { CallRowActions } from "./call-row-actions";
import { offeredOptions, optionList } from "@/modules/settings/option-lists";
import { CallListRefresher } from "./call-list-refresher";
import { CallStatusBadge } from "./call-status-badge";
import { ChartTips } from "./chart-tip";
import { CardHead, Section } from "./report-ui";
import { Clock, DayColumns, Heatmap, Legend, Num, ShadeKey, SplitBar, TONE, type DayColumn, type VizTone } from "./viz";
import {
  clampPage,
  datesLabel,
  hiddenParams,
  pageCount,
  reportsHref,
  type ParsedReportParams,
  type ReportParams,
  type ReportScope,
} from "./params";
import { dateLocale } from "@/common/date-format";

/** Coarse ETA for the call progress chip: "45s" under a minute, else "~2m". */
function formatEtaSeconds(secs: number): string {
  return secs >= 90 ? `${Math.round(secs / 60)}m` : `${secs}s`;
}

// Only states that advance ON THEIR OWN drive the auto-refresh. "queued" (a
// recording awaiting a backfill that won't happen without an operator) and the
// terminal states must not trigger perpetual 15s polling.
const CALL_IN_FLIGHT = new Set(["transcribing", "analyzing"]);

// Review F6 M-3: a Cape recording plays through Fennec's own route, which fetches it from Cape on press.
const playable = (url: string | null) => features.capeLink() && !!url?.startsWith("/api/calls/cape/");

const DIRECTIONS = ["all", "outbound", "inbound"] as const;

/** The Overview's rate: one decimal, and "no calls" where there is nothing to divide by. */
const rate = (value: number | null) => (value === null ? "no calls" : `${Math.round(value * 1000) / 10}%`);

/** How each outcome is drawn: a booking or a qualified call is good news, a refusal bad, no answer quiet. */
const OUTCOME_TONE: Record<string, VizTone> = {
  meeting_booked: "good",
  qualified_opportunity: "good",
  do_not_contact: "bad",
  disqualified: "bad",
  busy: "rest",
  no_answer: "rest",
  wrong_number: "rest",
};

const WEEKDAY = (weekday: number) => new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" }).format(new Date(Date.UTC(2026, 0, 4 + weekday)));
const dayOf = (date: string) => new Date(`${date}T12:00:00Z`);

/**
 * Calls: the calling rhythm, then the call log.
 *
 * The rhythm is the Overview's outreach for these dates and this rep: the
 * headline reads `outboundCalls` (outreach calls, answered, and the calls to
 * the pipeline and unattributed, by `touchSide`) and `outreachBookings`
 * (meetings booked from outreach, the Overview's "Meetings booked
 * (outreach)"), and the pictures under it read `callRhythm`, which counts with
 * the same predicates, so a day's columns add up to the headline. Calls per day sit against the daily calling target when
 * one is set, with each booking under its day; then when people answer, by
 * weekday and hour; then, with more than one rep calling, who made the calls.
 *
 * The call log is every logged call in both directions, calls to the pipeline
 * included, with its own direction, outcome and search filters, and, with
 * Corsac, the document opens after it.
 */
export async function CallsTab({
  parsed,
  current,
  scope,
  ownerId,
  pageSize,
  children,
  now = new Date(),
}: {
  parsed: ParsedReportParams;
  /** The URL state, without a rep the roster could not resolve. */
  current: ReportParams;
  scope: ReportScope;
  ownerId?: string;
  pageSize: number;
  children?: ReactNode;
  now?: Date;
}) {
  const [t, tv, tc, tt] = await Promise.all([
    getTranslations("reports"),
    getTranslations("reports.viz"),
    getTranslations("common"),
    getTranslations("timeline"),
  ]);
  const { callOutcome, callQ, callDir, callPage } = parsed;
  const { window, drill } = scope;
  const callHref = (overrides: Partial<ReportParams>): string => reportsHref(current, overrides);

  const [outreach, bookings, rhythm, targets, calls, callsResult, outcomeItems] = await Promise.all([
    outboundCalls(db, { ...window, ownerId }),
    outreachBookings(db, { ...window, ownerId }),
    callRhythm(db, { ...window, ownerId }, now),
    listCallTargets(db),
    // The list below narrows by direction, outcome and search, and so do the
    // log's figures above it, so a figure and the rows under it are one set.
    callActivity(db, { ...window, ownerId, outcome: callOutcome, direction: callDir, query: callQ || undefined }),
    recentCalls(db, {
      ...window,
      ownerId,
      outcome: callOutcome,
      direction: callDir,
      query: callQ || undefined,
      limit: pageSize,
      offset: (callPage - 1) * pageSize,
      signalExtractionOn: features.callSignalExtraction(),
    }),
    // The call outcomes as the instance orders and names them (Anselm).
    optionList(db, "call_outcome"),
  ]);
  const outcomeName = (key: string) => outcomeItems.find((i) => i.key === key)?.label ?? t(`callOutcomes.${key}`);
  const callRows = callsResult.rows;
  const callTotal = callsResult.total;
  const callPages = pageCount(callTotal, pageSize);

  // A page index outlives the result it was counted against; land on the last
  // page that has rows rather than an empty list under non-zero figures.
  const at = clampPage(callPage, callTotal, pageSize);
  if (at !== callPage) redirect(callHref({ callPage: at > 1 ? String(at) : undefined }));

  // The list's own filters: what "clear" clears.
  const listFiltered = Boolean(callQ || callDir || callOutcome);
  const dir: (typeof DIRECTIONS)[number] = callDir === "inbound" || callDir === "outbound" ? callDir : "all";
  const booked = bookings.length;
  const drillAs = (metric: string, extra: Record<string, string | undefined> = {}) => drill(metric, { owner: ownerId, ...extra });
  const tag = (metric: string) => (chunks: ReactNode) => <Num href={drillAs(metric)}>{chunks}</Num>;
  const dates = datesLabel(window, now);

  // Calls per day, a week a column once the dates run past two months.
  const target = targets.find((x) => x.period === "day" && x.ownerId === (ownerId ?? null))?.calls;
  const weekly = rhythm.days.length > 62;
  const columns: Array<DayColumn & { unattributed: number; answered: number; last: string }> = [];
  for (const day of rhythm.days) {
    const key = weekly ? weekStartOf(day.date) : day.date;
    const prior = columns.at(-1);
    const col = prior?.key === key ? prior : { key, label: "", netNew: 0, toPipeline: 0, unattributed: 0, tip: "", answered: 0, last: day.date };
    col.netNew += day.netNew;
    col.toPipeline += day.toPipeline;
    col.unattributed += day.unattributed;
    col.answered += day.answered;
    col.last = day.date;
    if (col !== prior) columns.push(col);
  }
  for (const col of columns) {
    const first = dayOf(col.key);
    const label = new Intl.DateTimeFormat(dateLocale(), { weekday: weekly ? undefined : "short", day: "numeric", month: "short", timeZone: "UTC" }).format(first);
    col.label = weekly ? label : String(first.getUTCDate());
    col.weekend = !weekly && !inBusinessWeek(col.key);
    col.href = drillAs("calls", { range: "custom", from: col.key, to: col.last });
    col.tip = tv("calls.dayTip", { netNew: col.netNew, pipeline: col.toPipeline, unattributed: col.unattributed, date: weekly ? `${label} to ${new Intl.DateTimeFormat(dateLocale(), { day: "numeric", month: "short", timeZone: "UTC" }).format(dayOf(col.last))}` : label, answered: col.answered });
  }
  const working = rhythm.days.filter((d) => inBusinessWeek(d.date));
  const metDays = target ? working.filter((d) => d.netNew >= target).length : 0;
  // Per working day (holidays off too) and per week of the days the business works, as the Overview's Outreach calls tile reads.
  const workingDays = rhythm.days.filter((d) => isBusinessDay(businessWallClock(d.date, "12:00"))).length;
  const pace = (n: number) => String(Math.round(n * 10) / 10);

  // When people answer: the working week and any other day called on (1 Monday … 7 Sunday), and the hours from the first called to the last.
  const week = businessWeek().map((d) => d || 7);
  const weekdays = [1, 2, 3, 4, 5, 6, 7].filter((d) => week.includes(d) || rhythm.grid.some((c) => c.weekday === d));
  const called = rhythm.grid.map((c) => c.hour);
  const firstHour = Math.min(8, ...called), lastHour = Math.max(18, ...called);
  const hours = Array.from({ length: lastHour - firstHour + 1 }, (_, i) => firstHour + i);
  const bestSlot = [...rhythm.grid].filter((c) => c.dials >= 2).sort((a, b) => b.answered - a.answered || b.dials - a.dials)[0];
  const repTop = Math.max(1, ...rhythm.reps.map((r) => r.dials));

  return (
    <ChartTips className="space-y-6">
      <Card className="overflow-hidden">
        <CardHead icon={CalendarClock} title={tv("calls.title")} aside={<Clock>{dates}</Clock>} />
        <div className="space-y-4 px-5 py-5">
          <p className="text-[15px] leading-relaxed">
            {tv.rich("calls.headline", { made: outreach.made, answered: outreach.connected, rate: rate(outreach.connectRate), booked, mk: tag("calls"), an: tag("connected_calls"), bk: tag("outreach_bookings") })}{" "}
            {booked > 0 && outreach.made > 0 ? tv("calls.perBooking", { n: Math.round(outreach.made / booked) }) : null}{" "}
            {/* The Overview's talk time and average call, which it no longer shows by default (Bastian). */}
            {outreach.connected > 0 ? tv("calls.talk", { talk: formatDuration(outreach.totalTalkSecs), avg: formatDuration(outreach.avgTalkSecs) }) : null}{" "}
            {workingDays > 0 ? tv("calls.pace", { perDay: pace(outreach.made / workingDays), perWeek: pace((outreach.made * businessWeek().length) / workingDays) }) : null}{" "}
            {outreach.toPipeline > 0 ? tv.rich("calls.pipeline", { count: outreach.toPipeline, p: tag("pipeline_calls") }) : null}{" "}
            {outreach.unattributed > 0 ? tv.rich("calls.unattributed", { count: outreach.unattributed, u: tag("unattributed_calls") }) : null}{" "}
            {target ? tv("calls.target", { target, met: metDays, days: working.length }) : null}
          </p>
          {rhythm.netNew + rhythm.toPipeline + rhythm.unattributed === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">{tv("calls.none")}</p>
          ) : (
            <>
              <Legend items={[
                { tone: "focus", label: tv("calls.netNew") },
                { tone: "pipeline", label: tv("calls.toPipeline") },
                ...(rhythm.unattributed > 0 ? [{ tone: "faint" as const, label: tv("calls.unattributedKey") }] : []),
                ...(target && !weekly ? [{ tone: "line" as const, label: tv("calls.targetLine", { n: target }) }] : []),
              ]} />
              <DayColumns days={columns} target={weekly ? undefined : target} targetLabel={target ? tv("calls.targetLine", { n: target }) : undefined} />
            </>
          )}
        </div>
      </Card>

      {rhythm.netNew > 0 ? (
        <div className={rhythm.reps.length > 1 ? "grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]" : ""}>
          <Card className="overflow-hidden">
            <CardHead level={3} icon={Grid3x3} title={tv("calls.heatTitle")} aside={<Clock>{dates}</Clock>} />
            <div className="space-y-4 px-5 py-5">
              <div className="flex flex-wrap items-baseline justify-between gap-3">
                <p className="text-sm">
                  {bestSlot ? tv.rich("calls.heatBest", { slot: `${WEEKDAY(bestSlot.weekday)} ${String(bestSlot.hour).padStart(2, "0")}:00`, answered: bestSlot.answered, dials: bestSlot.dials, b: (chunks) => <strong>{chunks}</strong> }) : tv("calls.heatHint")}
                </p>
                <ShadeKey fewer={tv("calls.fewer")} more={tv("calls.more")} />
              </div>
              <Heatmap
                cells={rhythm.grid}
                days={weekdays.map((weekday) => ({ weekday, label: WEEKDAY(weekday) }))}
                hours={hours}
                tip={(cell, day) => tv("calls.heatTip", { dials: cell.dials, answered: cell.answered, day, hour: String(cell.hour).padStart(2, "0") })}
                rateTip={(hour, dials, answered) => tv("calls.rateTip", { pct: Math.round((answered / dials) * 100), hour: String(hour).padStart(2, "0"), answered, dials })}
                words={{ answered: tv("calls.answeredRow") }}
              />
              <p className="text-xs text-muted-foreground">{tv("calls.heatHint")}</p>
            </div>
          </Card>
          {rhythm.reps.length > 1 ? (
            <Card className="overflow-hidden">
              <CardHead level={3} icon={UsersRound} title={tv("calls.repsTitle")} />
              <ul className="space-y-2 px-5 py-5">
                {rhythm.reps.map((rep) => (
                  <li key={rep.ownerId ?? "none"}>
                    <Link href={drillAs("calls", { owner: rep.ownerId ?? undefined }) ?? "#"} data-tip={tv("calls.repTip", { dials: rep.dials, answered: rep.answered, name: rep.name ?? tc("unassigned") })}
                      className="grid grid-cols-[minmax(5rem,8rem)_1fr_2.5rem] items-center gap-3 rounded-lg px-1 py-1 hover:bg-[var(--fx-hover,var(--fx-accent-soft))]">
                      <span className="inline-flex min-w-0 items-center gap-2 text-sm"><Avatar name={rep.name ?? "?"} hue={personHue(rep.ownerId)} person={rep.ownerId} size="xs" /><span className="truncate">{rep.name ?? tc("unassigned")}</span></span>
                      <span aria-hidden className="flex h-2.5 gap-0.5" style={{ width: `${(rep.dials / repTop) * 100}%` }}>
                        {rep.answered > 0 ? <span className="h-full rounded-l-[4px]" style={{ flexGrow: rep.answered, background: TONE.focus }} /> : null}
                        {rep.dials > rep.answered ? <span className="h-full rounded-r-[4px]" style={{ flexGrow: rep.dials - rep.answered, background: TONE.rest }} /> : null}
                      </span>
                      <strong className="text-right text-sm tabular-nums">{rep.dials}</strong>
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
        </div>
      ) : null}

      <Section
        id="call-log-title"
        title={t("callLogTitle")}
        aside={
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <SegmentedLinks
              label={t("callDirectionLabel")}
              value={dir}
              options={DIRECTIONS.map((d) => ({ value: d, label: d === "all" ? t("callAll") : t(`callDirection.${d}`) }))}
              href={(d) => callHref({ callDir: d === "all" ? undefined : d })}
              className="min-w-0 shrink overflow-x-auto"
            />
            {/* GET form: every other filter rides along. */}
            <FilterForm action="/reports" className="flex items-center gap-1.5">
              {hiddenParams(current, ["callQ", "callPage"]).map(([k, v]) => (
                <input key={k} type="hidden" name={k} value={v} />
              ))}
              <input type="search" name="callQ" defaultValue={callQ} aria-label={t("callSearchPlaceholder")} placeholder={t("callSearchPlaceholder")} className="fx-input fx-input-sm w-48" />
              <button type="submit" className="fx-press rounded-lg border border-border px-2.5 py-1 text-xs text-muted-foreground hover:bg-secondary/50">
                {tc("search")}
              </button>
            </FilterForm>
          </div>
        }
      >
        <div className="space-y-4">
          <Card className="overflow-hidden">
            <CardHead
              level={3}
              icon={ListFilter}
              title={tv("calls.outcomesTitle")}
              aside={
                <span className="text-xs text-muted-foreground">
                  {tv("calls.logLine", { dials: calls.totalDials, connected: calls.connected, talk: formatDuration(calls.totalTalkSecs) })}
                </span>
              }
            />
            {/* Each outcome is the list's filter: a click narrows the calls
                below to it and a second click clears it. It keeps the whole
                log under a picked outcome, or there would be nothing to pick. */}
            <div className="space-y-2 px-5 py-4">
              <SplitBar
                label={t("callOutcomesTitle")}
                parts={calls.byOutcome.filter((o) => o.count > 0 || o.outcome === callOutcome).map((o) => ({
                  key: o.outcome,
                  label: outcomeName(o.outcome),
                  count: o.count,
                  tone: OUTCOME_TONE[o.outcome] ?? "focus",
                  href: callHref({ callOutcome: callOutcome === o.outcome ? undefined : o.outcome }),
                  selected: callOutcome ? callOutcome === o.outcome : undefined,
                }))}
              />
              <p className="text-xs text-muted-foreground">{tv("calls.outcomesHint")}</p>
            </div>
          </Card>

          <Card className="overflow-hidden">
            <CallListRefresher active={callRows.some((c) => CALL_IN_FLIGHT.has(c.processing.state))} />
            <CardHead
              level={3}
              icon={PhoneCall}
              title={<>{t("callRecentTitle")}<span className="text-sm font-normal text-muted-foreground tabular-nums">{t("callCountTotal", { count: callTotal })}</span></>}
              aside={
                listFiltered ? (
                  <Link href={callHref({ callQ: undefined, callDir: undefined, callOutcome: undefined })} scroll={false} className="text-xs font-medium text-accent-700 hover:underline">
                    {tc("clearFilters")}
                  </Link>
                ) : null
              }
            />
            {callRows.length === 0 ? (
              listFiltered ? (
                <EmptyState bare icon={PhoneOff} headingLevel={3} title={tc("noMatches")} hint={tc("noMatchesHint")} />
              ) : (
                <EmptyState bare icon={PhoneOff} headingLevel={3} title={t("callNoneInWindow")} />
              )
            ) : (
              // The calls scroll inside the card, so the filters above stay in reach,
              // and one or two calls do not shrink it (Dorian).
              <ul className="max-h-[720px] min-h-[360px] divide-y divide-border overflow-y-auto overscroll-contain">
                {callRows.map((c) => (
                  <li key={c.id} className="px-5 py-3 text-xs transition-colors duration-(--fx-motion-press) hover:bg-(--fx-surface-tint)">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        {c.contactName ? (
                          <Avatar name={c.contactName} hue={personHue(c.contactId)} person={c.contactId} size="md" />
                        ) : (
                          <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-full bg-secondary text-muted-foreground"><Phone size={14} /></span>
                        )}
                        <div className="min-w-0">
                          {c.contactId ? (
                            <Link href={`/contacts/${c.contactId}`} className="text-sm font-medium text-foreground hover:text-accent-700 hover:underline">
                              {c.contactName ?? c.externalNumber ?? <NoValue />}
                            </Link>
                          ) : (
                            <span className="text-sm font-medium text-foreground">
                              {c.externalNumber ?? <NoValue />}
                              <span className="ml-1.5 rounded-full bg-accent-100 px-1.5 py-0.5 text-xs font-medium text-accent-700">{t("callNotInContacts")}</span>
                            </span>
                          )}
                          <div className="mt-0.5 truncate text-muted-foreground">
                            {c.direction === "inbound" || c.direction === "outbound" ? t(`callDirection.${c.direction}`) : c.direction}
                            {c.via && c.via !== "mobile" ? ` · ${tt(`via.${c.via}`)}` : ""} · {c.agentEmail ?? <NoValue />}
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <div className="text-right text-muted-foreground">
                          <div className="tabular-nums">
                            {c.outcome ? outcomeName(c.outcome) : <NoValue />}
                            {c.talkTimeSec > 0 ? ` · ${formatDuration(c.talkTimeSec)}` : ""}
                          </div>
                          <div className="text-muted-foreground/70">{timeAgo(c.startedAt)}</div>
                        </div>
                        <CallRowActions callId={c.id} outcomes={offeredOptions(outcomeItems)} outcome={c.outcome} notes={c.notes} label={c.contactName ?? c.externalNumber ?? c.id} />
                      </div>
                    </div>
                    <div className="pl-[42px]">
                      <CallStatusBadge
                        state={c.processing.state}
                        percent={c.processing.percent}
                        label={t(`callStatus.${c.processing.state}`)}
                        eta={c.processing.etaSeconds != null ? t("callStatusEtaLeft", { eta: formatEtaSeconds(c.processing.etaSeconds) }) : null}
                      />
                      {c.notes ? (
                        <p className="mt-1 whitespace-pre-wrap text-muted-foreground">
                          <span className="font-medium text-foreground/80">{t("callNotesLabel")}</span> {c.notes}
                        </p>
                      ) : null}
                      {playable(c.recordingUrl) ? (
                        <audio controls preload="none" src={c.recordingUrl!} aria-label={t("callRecording")} className="mt-1.5 h-8 w-full max-w-sm" />
                      ) : null}
                      {c.transcript ? (
                        <details className="mt-1.5">
                          <summary className="cursor-pointer text-xs font-medium text-accent-700 hover:text-accent-800">{t("callTranscript")}</summary>
                          <pre className="mt-1 max-h-56 overflow-auto rounded-lg border border-border bg-secondary/30 p-3 text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground/90">
                            {c.transcript}
                          </pre>
                        </details>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {/* The app's pager, which hides itself on a single page. */}
            {callTotal > pageSize ? (
              <div className="border-t border-border px-5 py-3">
                <PagerLinks
                  path="/reports"
                  param="callPage"
                  page={callPage}
                  pageSize={pageSize}
                  total={callTotal}
                  shown={callRows.length}
                  label={tc("page", { page: callPage, pages: callPages })}
                  hrefTemplate={callHref({ callPage: "{page}" })}
                />
              </div>
            ) : null}
          </Card>
        </div>
      </Section>

      {children}
    </ChartTips>
  );
}
