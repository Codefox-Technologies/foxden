import Link from "next/link";
import { ArrowUpRight, CalendarCheck, Clock3, Mail, Percent, Phone, PhoneCall, Send, Timer, UserPlus, UsersRound } from "lucide-react";
import { formatDuration } from "@codefox/shared/format";
import { inBusinessWeek } from "@/common/business-days";
import { hrefWith } from "@codefox/shared/list/params";
import { Card } from "@/components/ui";
import type { OutreachChannel } from "@/modules/reporting/outreach";
import type { SalesOverview } from "@/modules/reporting/sales-overview";
import type { OverviewEngineNumbers } from "@/modules/dashboards/card";
import { ChartTips } from "./reports/chart-tip";
import { DayColumns, Num, type DayColumn } from "./reports/viz";
import { countChange, previousName } from "./meetings-section";
import { BOOKED_NOTE, OUTREACH_GRID, touchesNote } from "./overview-shared";
import type { DatesCallTarget } from "./call-target-lines";
import { recordWords } from "@/lib/record-words";
import { dateLocale } from "@/common/date-format";

const rate = (value: number | null) => value === null ? "Not available" : `${Math.round(value * 1000) / 10}%`;
const avg = (value: number | null) => value === null ? "–" : String(Math.round(value * 10) / 10);
const CHANNEL: Record<OutreachChannel, { label: string; one: string; many: string }> = {
  calls: { label: "Calls", one: "call", many: "calls" },
  emails: { label: "Emails", one: "email", many: "emails" },
  linkedin: { label: "LinkedIn", one: "LinkedIn message", many: "LinkedIn messages" },
};
/** The drill behind each cell of the split: every touch on the channel, then each side. */
const SPLIT_DRILLS: Record<OutreachChannel, [string, string, string, string]> = {
  calls: ["all_calls", "calls", "pipeline_calls", "unattributed_calls"],
  emails: ["emails", "outreach_emails", "pipeline_emails", "unattributed_emails"],
  linkedin: ["linkedin", "outreach_linkedin", "pipeline_linkedin", "unattributed_linkedin"],
};
/** The tile grid for each count of tiles (overview-shared.ts, which the skeleton reads too). */
const GRID = OUTREACH_GRID;
const dayOf = (date: string) => new Date(`${date}T12:00:00Z`);
const short = (date: string) => new Intl.DateTimeFormat(dateLocale(), { day: "numeric", month: "short", timeZone: "UTC" }).format(dayOf(date));

/**
 * Outreach on the Overview (Bastian and Anselm): every call, email and
 * LinkedIn message split into outreach, pipeline and unattributed by the side
 * its person stood on when it was made (`touchSide`), and the outreach
 * numbers counted from outreach alone: per day and per week, connect rate,
 * talk, the booking rates (over outreach bookings), the meetings booked
 * split outreach and pipeline, and the people approached. Every number opens its records.
 *
 * Outreach calls carry the calling target for the dates, and net-new leads
 * processed sits beside them against the stretch before (Bastian).
 * Outreach attempts (calls and emails added up), the connect rate, talk time,
 * the average call and LinkedIn show only when ticked (Bastian:
 * "The outreach attempts (calls + emails) is not necessary", "Remove the talk
 * time and avg talk time", "Move LinkedIn stats off the overview", and of the
 * connect rate "should not be represented in the overview"); sales_overview
 * still returns them all. `shows` is the Overview's Customise list, and decides the
 * cards inside the section too.
 */
export async function OutreachSection({ data, callsHref, drillParams = {}, parts, title = "Outreach", callTarget = null, engine }: { data: SalesOverview; callsHref: string; drillParams?: Record<string, string | undefined>; parts: string[]; title?: string; callTarget?: DatesCallTarget | null; engine?: Pick<OverviewEngineNumbers, "outreachCalls" | "dials" | "emails"> }) {
  // The parts shown, in order (`overviewParts`): its Configure panel's and the Overview's off list (Corwin).
  const shows = (part: string) => parts.includes(part);
  // The instance's words for a lead and an opportunity (Corwin).
  const w = await recordWords();
  const at = (part: string) => (shows(part) ? parts.indexOf(part) : parts.length);
  const drill = (metric: string, previous?: boolean) => hrefWith("/overview/detail", { ...drillParams, metric, previous: previous ? "1" : undefined });
  const { calls, emails, outreach: o, bookingRates } = data;
  const b = o.bookings, before = data.previousBookings;
  const against = previousName(drillParams.range, data.period), Against = against[0]!.toUpperCase() + against.slice(1);
  const counted = o.counted.map((channel) => CHANNEL[channel].label.toLowerCase()).join(" and ");
  const countedLabel = o.counted.map((channel) => CHANNEL[channel].label).join(" + ");
  const pace = (channel: OutreachChannel) => `${avg(o.perDay[channel])} a working day · ${avg(o.perWeek[channel])} a week`;
  const netNewBefore = data.previousNetNewLeads?.count;
  type Tile = { part: string; id: string; label: string; value: string | number; hint: string; icon: typeof Phone; metric: string; of?: number | null; change?: ReturnType<typeof countChange> | null; previous?: number };
  const tiles: Tile[] = [
    { part: "outreachAttempts", id: "Outreach attempts", label: "Outreach attempts", value: o.attempts, hint: `${countedLabel}, outreach only`, icon: Send, metric: "outreach_attempts" },
    // "24 of 30", with the target as set beside the pace (Bastian: "Show the daily targets next to the outreach numbers").
    // Outreach calls, every call and every email are the report engine's (the gallery's widgets of those names).
    { part: "calls", id: "Calls made", label: "Outreach calls", value: engine?.outreachCalls.value ?? calls.made, of: callTarget?.total, hint: callTarget ? `Target ${callTarget.rate}${o.workingDays > 1 ? ` · ${avg(o.perDay.calls)} a working day` : ""}` : pace("calls"), icon: Phone, metric: "calls" },
    { part: "emails", id: "Emails sent", label: "Outreach emails", value: emails.outreach, hint: pace("emails"), icon: Mail, metric: "outreach_emails" },
    { part: "netNew", id: "Net-new leads", label: w("Net-new leads processed"), value: o.netNewLeads, hint: w("Leads first touched in these dates"), icon: UserPlus, metric: "net_new_leads",
      previous: netNewBefore, change: netNewBefore === undefined ? null : countChange(o.netNewLeads, netNewBefore, against) },
    { part: "connectRate", id: "Connect rate", label: "Connect rate", value: rate(calls.connectRate), hint: `${calls.connected} of ${calls.made} answered`, icon: PhoneCall, metric: "connected_calls" },
    { part: "talkTime", id: "Total talk time", label: "Talk time", value: formatDuration(calls.totalTalkSecs), hint: "Answered outreach calls", icon: Clock3, metric: "connected_calls" },
    { part: "avgCall", id: "Avg talk time", label: "Avg call", value: calls.connected ? formatDuration(calls.avgTalkSecs) : "Not available", hint: "Per answered call", icon: Timer, metric: "connected_calls" },
    { part: "perDial", id: "Call booking rate", label: "Booked per dial", value: rate(bookingRates.perCall), hint: `${bookingRates.booked} outreach booked ÷ ${calls.made} dials`, icon: Percent, metric: "outreach_bookings" },
    { part: "perAnswered", id: "Connected → meetings", label: "Booked per answered call", value: rate(bookingRates.perConnection), hint: `${bookingRates.booked} outreach booked ÷ ${calls.connected} answered`, icon: Percent, metric: "outreach_bookings" },
  ].filter((tile) => shows(tile.part)).sort((a, b) => parts.indexOf(a.part) - parts.indexOf(b.part));
  const [grid, lastSpan] = GRID[tiles.length] ?? GRID[8]!;

  // Outreach touches per day on the counted channels, a week a column past two months. The picture's numbers
  // are the tiles' and open from them; a column stays in the Overview's dates rather than opening one day of them.
  const weekly = o.days.length > 62;
  const touches = (row: Record<OutreachChannel, number>) => o.counted.reduce((n, channel) => n + row[channel], 0);
  const columns: DayColumn[] = (weekly ? o.weeks.map((w) => ({ ...w, date: w.week })) : o.days).map((row) => {
    const words = o.counted.filter((channel) => row[channel]).map((channel) => `${row[channel]} ${row[channel] === 1 ? CHANNEL[channel].one : CHANNEL[channel].many}`);
    return {
      key: row.date,
      label: weekly ? short(row.date) : String(dayOf(row.date).getUTCDate()),
      weekend: !weekly && !inBusinessWeek(row.date),
      netNew: touches(row),
      toPipeline: 0,
      tip: `${touches(row)} outreach ${touches(row) === 1 ? "touch" : "touches"}\n${weekly ? `Week of ${short(row.date)}` : short(row.date)}${words.length ? ` · ${words.join(", ")}` : ""}`,
    };
  });

  return <section aria-labelledby="outreach-title" data-viz="outreach">
    <div className="mb-4 flex items-baseline justify-between gap-3">
      <h3 id="outreach-title" className="text-lg font-semibold">{title}</h3>
      <Link href={callsHref} className="inline-flex items-center gap-1 text-xs font-medium text-accent-700">View calls<ArrowUpRight size={14} aria-hidden /></Link>
    </div>
    {/* Five tiles by default, up to nine ticked: GRID lays each count out. The
        negative margin tucks the last column's and row's rules under the
        card's own edge. */}
    {tiles.length > 0 && <Card className="overflow-hidden border-t-2 border-t-[var(--viz-focus)]">
      <div className={`-mr-px -mb-px grid grid-cols-2 ${grid}`}>
        {tiles.map((item) => <div key={item.id} className={`flex min-w-0 flex-col border-r border-b border-border transition-colors hover:bg-[var(--fx-hover,var(--fx-accent-soft))] ${lastSpan}`}>
          {/* The hover is the whole tile, as tall as the row: a neighbour that wraps makes it taller than its own link (Corwin). */}
          <Link href={drill(item.metric)} title={`${item.label}: ${item.hint}`} className={`block flex-1 p-4 ${item.previous !== undefined ? "pb-2" : ""}`}>
            <div className="flex items-center gap-2 text-sm text-muted-foreground xl:whitespace-nowrap"><item.icon size={16} className="shrink-0 text-[var(--viz-focus)]" aria-hidden /><span className="xl:truncate">{item.label}</span></div>
            <div className="mt-3 flex flex-wrap items-baseline gap-x-2">
              <span className={`text-2xl font-semibold tracking-tight tabular-nums ${item.id === "Connect rate" && calls.connected ? "text-[var(--fx-success)]" : ""}`} data-metric={item.id}>{item.value}</span>
              {item.of != null && <span className="text-sm text-muted-foreground tabular-nums" data-metric={`${item.id} target`}>of {item.of}</span>}
              {item.change && <span className={`text-xs font-medium ${item.change.good === null ? "text-muted-foreground" : item.change.good ? "text-success-700" : "text-danger-700"}`}>{item.change.words}</span>}
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground xl:truncate">{item.hint}</p>
          </Link>
          {item.previous !== undefined && <Link href={drill(item.metric, true)} title={`${item.label}, ${against}: ${w("open its leads")}`} className="block px-4 pb-4 text-xs text-muted-foreground hover:text-accent-700 xl:truncate">
            {Against}: <span className="font-medium tabular-nums text-foreground" data-metric={`${item.id} before`}>{item.previous}</span>
          </Link>}
        </div>)}
      </div>
    </Card>}

    {(shows("touchesBySide") || shows("outreachPeople") || shows("outreachPerDay")) && <div className={`mt-4 grid gap-4 ${shows("touchesBySide") && (shows("outreachPeople") || shows("outreachPerDay")) ? "lg:grid-cols-2" : ""}`}>
      {/* The two panels, and the two halves of the second, in the card's order. */}
      {shows("touchesBySide") && <Card className="overflow-hidden" style={{ order: at("touchesBySide") }}>
        <div className="border-b border-border px-5 py-3">
          <h4 className="text-sm font-semibold">Every touch, by side</h4>
          <p className="mt-0.5 text-xs text-muted-foreground">On the side its person stood on when it was made.</p>
        </div>
        {/* Its own scroll when four columns do not fit (half a 1024px screen). */}
        <div className="overflow-x-auto">
        <table className="w-full text-sm tabular-nums">
          <thead><tr className="text-xs text-muted-foreground">
            <th scope="col" className="px-5 py-2 text-left font-medium"><span className="sr-only">Channel</span></th>
            {["Total", "Outreach", "Pipeline", "Unattributed"].map((head) => <th key={head} scope="col" className="px-3 py-2 text-right font-medium">{head}</th>)}
          </tr></thead>
          <tbody className="divide-y divide-border">{(["calls", "emails", ...(shows("linkedin") ? ["linkedin"] as const : [])] as const).map((channel) => {
            const split = o.channels[channel];
            const total = channel === "calls" ? engine?.dials.value : channel === "emails" ? engine?.emails.value : undefined;
            const cells = [total ?? split.total, split.outreach, split.toPipeline, split.unattributed];
            return <tr key={channel} className={o.counted.includes(channel) ? "" : "text-muted-foreground"}>
              <th scope="row" className="px-5 py-2.5 text-left font-medium">{CHANNEL[channel].label}{o.counted.includes(channel) ? null : <span className="ml-2 text-xs font-normal">not counted</span>}</th>
              {cells.map((value, i) => <td key={i} className="px-3 py-2.5 text-right">
                <Num href={drill(SPLIT_DRILLS[channel][i]!)} className={i === 1 ? "" : "font-normal"}><span data-metric={`${CHANNEL[channel].label} ${["total", "outreach", "pipeline", "unattributed"][i]}`}>{value}</span></Num>
              </td>)}
            </tr>;
          })}</tbody>
        </table>
        </div>
        <p className="border-t border-border px-5 py-3 text-xs text-muted-foreground">{w(touchesNote(weekly ? "week" : "day", counted))}</p>
      </Card>}

      {(shows("outreachPeople") || shows("outreachPerDay")) && <Card className="flex flex-col overflow-hidden" style={{ order: Math.min(at("outreachPeople"), at("outreachPerDay")) }}>
        {shows("outreachPeople") && <div className={`grid grid-cols-2 ${shows("outreachPerDay") && at("outreachPeople") < at("outreachPerDay") ? "border-b border-border" : ""}`} style={{ order: at("outreachPeople") }}>
          {/* Every meeting booked in the dates, split as the calls are (Bastian), beside the stretch before. */}
          <div className="min-w-0 border-r border-border p-4" title={w("Meetings booked in these dates, by the day booked, whenever they sit: pipeline when the person was already on an open opportunity or had another meeting still due, otherwise outreach; each once however many people attend")}>
            <Link href={drill("bookings")} className="block hover:text-accent-700">
              <div className="flex items-center gap-2 text-sm text-muted-foreground"><CalendarCheck size={16} className="shrink-0 text-[var(--viz-focus)]" aria-hidden /><span className="xl:truncate">Meetings booked</span></div>
              <div className="mt-3 text-2xl font-semibold tracking-tight tabular-nums" data-metric="Meetings booked">{b.total}</div>
            </Link>
            <p className="mt-1.5 text-xs text-muted-foreground">
              <Num href={drill("outreach_bookings")}><span data-metric="Meetings booked (outreach)">{b.outreach}</span></Num> outreach · <Num href={drill("pipeline_bookings")}><span data-metric="Meetings booked (pipeline)">{b.toPipeline}</span></Num> pipeline
              {b.unattributed > 0 && <> · <Num href={drill("unattributed_bookings")}><span data-metric="Meetings booked (no lead yet)">{b.unattributed}</span></Num> {w("no lead yet")}</>}
            </p>
            {before && <p className="mt-1 text-xs text-muted-foreground">
              {Against}: <Num href={drill("bookings", true)} className="font-medium"><span data-metric="Meetings booked before">{before.total}</span></Num> (<Num href={drill("outreach_bookings", true)} className="font-medium">{before.outreach}</Num> outreach · <Num href={drill("pipeline_bookings", true)} className="font-medium">{before.toPipeline}</Num> pipeline)
            </p>}
          </div>
          <div className="min-w-0 p-4" title="Each person once, on the side they stood on at their latest touch in these dates">
            <Link href={drill("people_approached")} className="block hover:text-accent-700">
              <div className="flex items-center gap-2 text-sm text-muted-foreground"><UsersRound size={16} className="shrink-0 text-[var(--viz-focus)]" aria-hidden /><span className="xl:truncate">People approached</span></div>
              <div className="mt-3 text-2xl font-semibold tracking-tight tabular-nums" data-metric="People approached">{o.people.approached}</div>
            </Link>
            <p className="mt-1.5 text-xs text-muted-foreground">
              <Num href={drill("people_outreach")}><span data-metric="People approached outreach">{o.people.outreach}</span></Num> outreach · <Num href={drill("people_pipeline")}><span data-metric="People approached pipeline">{o.people.pipeline}</span></Num> pipeline
            </p>
          </div>
        </div>}
        {shows("outreachPerDay") && <div className={shows("outreachPeople") && at("outreachPerDay") < at("outreachPeople") ? "border-b border-border" : undefined} style={{ order: at("outreachPerDay") }}><ChartTips className="px-5 py-4">
          <p className="mb-3 text-xs text-muted-foreground">Outreach per {weekly ? "week" : "day"}: {o.counted.map((channel) => `${avg(o.perDay[channel])} ${CHANNEL[channel].many} a working day, ${avg(o.perWeek[channel])} a week`).join("; ")}.</p>
          <DayColumns days={columns} height={88} />
        </ChartTips></div>}
      </Card>}
    </div>}
    {shows("outreachPeople") && <p className="mt-2 text-xs text-muted-foreground">{w(BOOKED_NOTE)}</p>}
    {emails.noSender > 0 && <p className="mt-2 text-xs text-muted-foreground">{emails.noSender} sent emails have no recorded sender and appear only in the team total.</p>}
  </section>;
}
