import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";
import { DASHBOARD_RANGES, type DashboardRange } from "@/modules/dashboards/spec";
import { MAIN_STEPS, type MainStep } from "@/modules/milestones/steps";
import { COUNTRY_KEYS } from "@/common/countries";
import { PERIOD_PRESETS, reportDay, type ReportRecords, type ReportResult } from "@/modules/reporting/report-query";
import { withUntrustedNote } from "../untrusted";

/**
 * The report engine's MCP surface, and the company funnel's: reads every key
 * gets, because the numbers are team-wide on every Fennec page. Bound in `runtime.ts` to the key's owner
 * (`owner: "me"`); faked in the tests.
 */
export interface ReportsLayer {
  /** Both records are checked by the engine, which names the path it refused. */
  runReport(input: {
    query: Record<string, unknown>;
    records?: Record<string, unknown>;
  }): Promise<ReportResult | ReportRecords>;
  /** The company funnel from the milestone log (`modules/funnel`); the period is resolved by the binding. */
  salesFunnel(input: FunnelToolInput & { startStep?: MainStep; compare?: boolean }): Promise<unknown>;
  meetingStats(input: FunnelToolInput): Promise<unknown>;
  /** What the outreach led to (`outreachToPipeline`); the period is resolved by the binding. */
  outreachToPipeline(input: OutreachToolInput): Promise<unknown>;
}

/** What outreach_to_pipeline takes: a period and the dashboard's filters, several of each. */
export interface OutreachToolInput {
  preset?: Exclude<DashboardRange, "custom">;
  from?: string;
  to?: string;
  ownerIds?: string[];
  leadSources?: string[];
  country?: string[];
  groupBy?: "rep" | "leadSource";
}

/** What both funnel reads take: a period, the two filters, and one number to list. */
export interface FunnelToolInput {
  preset?: Exclude<DashboardRange, "custom">;
  from?: string;
  to?: string;
  ownerId?: string;
  leadSource?: string;
  drill?: string;
}

const funnelPeriod = {
  // The dashboard's periods, so a widget and this tool never disagree about "last month".
  preset: z
    .enum(DASHBOARD_RANGES)
    .exclude(["custom"])
    .optional()
    .describe(`One of ${PERIOD_PRESETS.join(", ")} (this_month is the default); or send from and to`),
  from: reportDay.optional().describe("The first business date counted (YYYY-MM-DD), with to"),
  to: reportDay.optional().describe("The last business date counted (YYYY-MM-DD), with from"),
  ownerId: z.string().min(1).max(64).optional().describe("One person's numbers: a user id from list_users"),
  leadSource: z.string().min(1).max(200).optional().describe("One value of the lead source list (list_fields lead)"),
};

/** The three kinds of number, said once for both tools (Bastian's PRD, section 5). */
const KINDS =
  "Three kinds of number, kept apart: Funnel (a group of companies picked by when they started, and how far " +
  "each has got by today; conversion percentages appear only here), In the period (how many things happened " +
  "between two dates; no conversion, since a company booked in one month can sit in the next) and Now (where " +
  "things stand today; the period does not apply). ";

export function registerReportTools(server: McpServer, layer: ReportsLayer): void {
  server.registerTool(
    "run_report",
    {
      title: "Run a report",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Run a report over one record type: count its records, count the different values of a field (distinct), or the sum, avg, min or max of a number field, " +
        "for the whole set (`kind: metric`), per value of a field (`groups`: largest first, a stage grouping in stage order, unless `sort` " +
        "(value_desc, value_asc, label_asc, natural) says otherwise; `limit` 1–50, default 10, the rest folded into `other`), or per day/week/month/quarter/year of a " +
        "date field (`series`, every bucket present, empty ones 0). `query` is {object, measure?, groupBy?, " +
        "splitBy?, dateRange?, filters?, owner?, ownerField?, pipeline?, limit?, sort?}: object is lead, contact, company, deal, task, " +
        "call, activity, meeting or touch; measure {fn: count} (the default), {fn: distinct, field} (a field it can group by, or an activity's message), {fn: sum|avg|min|max, field, currency?}, or {fn: rate, match: " +
        "[1 to 5 filters]}: of the records counted, the percentage (0 to 100, one decimal; null with none) that hold every " +
        "match filter, per group or bucket too (Connect rate: calls, filters direction outbound and side outreach, match " +
        "connected true; Win rate: deals, status is_any_of won, lost, match status won, dated closedAt; Lead to meeting: " +
        "leads, filter contacted true, match meetingBooked true; Meeting show rate: leads, filter meetingBooked true, match " +
        "meetingHeld true, dated meetingBookedAt); " +
        "groupBy {field, bucket?}; splitBy {field} splits each group by a second field (a count or a sum, groups by a " +
        "field, not a date): `splits` lists its values, the largest first and past six folded into one {other: true}, and " +
        "each row's (and other's) `parts` follow them, adding up to the row; dateRange {field, preset} (today, this_week, last_week, this_month, " +
        "last_month, this_quarter, last_quarter, this_year, last_year, last_7_days, last_30_days, " +
        "last_90_days, last_365_days, all_time) or {field, from, to} (YYYY-MM-DD, both days counted); up to " +
        "10 filters {field, op, value} that must all hold (is, is_not, is_any_of, is_none_of, is_empty, " +
        "is_not_empty, gt, gte, lt, lte, between [a, b], contains; a money field such as valueCentimes is filtered in minor units (cents)); " +
        "owner anyone, me, a user id, or a list of me and user ids (a few reps together), read off ownerField when it names a person field (sentBy) " +
        "instead of the record's owner. Emails sent: activities, filter emailSent true, measure {fn: distinct, field: message} (a mail synced " +
        "from two mailboxes is one), ownerField sentBy, dated occurredAt. The field " +
        "keys, and what each can do (`report`: group, filter, measure, date), are list_fields'; deals also " +
        "measure daysToClose (closed ones) and daysInStage (open ones) and are dated closedAt; calls group and filter by side " +
        "(outreach, pipeline or unattributed, where the person stood when called, as the Overview splits them); leads by " +
        "contacted, meetingBooked and meetingHeld (yes or no), and are dated meetingBookedAt. A meeting is one person's row of a " +
        "meeting, as the Overview's funnel counts them (a lead marked sat before meetings were kept, and a move into a meeting stage with " +
        "no meeting to show, included): count {fn: distinct, field: meeting} for each meeting once; dated bookedAt (a booking) or " +
        "scheduledAt; outcome; owner is its lead's. Meetings booked: distinct meeting, dated bookedAt; held: also filter outcome sat, " +
        "dated scheduledAt. A touch is an outbound call, an email sent or a LinkedIn message logged, by its rep, sender or logger; " +
        "channel (calls, emails, linkedin), side (as calls), outreachChannel (on a channel outreach_channels counts), firstTouch (the " +
        "person's first since they became a lead, on such a channel) and firstTouchAt; distinct person for people, distinct touch for " +
        "each call, email or message once. People approached: distinct person, filters outreachChannel true and side is_not " +
        "unattributed, dated at; net-new leads processed: filters firstTouch true and side outreach, dated at. Leads, contacts, companies, deals, calls " +
        "and activities group and filter by country (an ISO code such as GB or ZA, or unknown; its own location, else its " +
        "company's, else a phone number's country code), worldRegion and timeZone: \"calls in the UK\" is the filter " +
        "{field: country, op: is, value: GB}. Periods start and end at midnight on " +
        "the business clock, and quarters and years follow the financial year. Money is never added across " +
        "currencies: a metric answers `money` with one total per currency (or the one measure.currency names), " +
        "and groups and series are in measure.currency, else the default currency, with valueCentimes; grouped by currency, " +
        "one row per currency, never folded. " +
        "Grouped or split by a multiselect field, a record counts once in each value it holds (once under None when it holds none), " +
        "so the groups can add up to more than the records; the result's `note` says so. " +
        "Grouping or filtering deals by stage (stageId) reads one pipeline: `pipeline` (a slug or id from " +
        "list_pipelines), else the default one. A group's `key` is the value the records hold (a lead source " +
        "however it was typed is one key), null for None. Test records (set_test_record) and the calls and " +
        "activity, meetings and touches about them are left out of every number; tasks are counted as they are. With `records`, answer the records behind one " +
        "number instead, exactly as many as it counted, as {total, rows: [{id, label, href}]}: {key} for a " +
        "group, {other: true} for the folded rest, {bucket} for a series point, {} for the whole set; limit " +
        "(≤200, default 50) and offset page it; newest first, or orderBy a date or number field, latest or highest " +
        "first, each row then carrying that field's `value` as text.",
      inputSchema: {
        query: z
          .record(z.unknown())
          .describe("The report: {object, measure, groupBy, splitBy, dateRange, filters, owner, ownerField, pipeline, limit, sort}; a part it cannot use is refused by its path"),
        records: z
          .record(z.unknown())
          .optional()
          .describe("List the records behind one number of the report: {key} | {other: true} | {bucket} | {}, with limit, offset and orderBy"),
      },
    },
    // Plain data, money already a string, so a plain stringify is the whole
    // answer. Its labels can be text from outside (an activity's title is a
    // synced mail's subject), so it carries the note list_synced_emails does.
    async (args) => withUntrustedNote({ content: [{ type: "text" as const, text: JSON.stringify(await layer.runReport(args)) }] }),
  );

  // The two reads over the milestone log and the Meetings box. Names in a
  // drill can be text from outside (a scraped company name), so both carry the
  // same note run_report does.
  server.registerTool(
    "sales_funnel",
    {
      title: "Sales funnel, counted in companies",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Count the sales funnel in companies, from the milestone log, with the route steps, the ways out and " +
        "where every booked company stands today. " +
        KINDS +
        "This is the Funnel: the companies whose first row of `startStep` in the milestone log falls in the period " +
        "(default outreach_attempted, Reached out; any main step can start it), each counted once per step however " +
        "many leads or opportunities it has, and a company that came back counted in the group of the cycle that " +
        "started in the period. `steps`: outreach_attempted (Reached out), contacted, discovery_booked, discovery_sat, " +
        "opportunity, negotiation, won, with each pipeline's own step filled in by negotiation or won just before it " +
        "(list_milestone_steps), each with the companies that reached it by today " +
        "and `conversion` from the step before. From opportunity on, a chain that shows discovery_sat counts only " +
        "companies that sat. `routeSteps` (the pipelines' other steps) with their " +
        "`shareOfOpportunities`, never in the chain. `waysOut`: droppedOut (no lead at discovery_booked, sat or " +
        "converted, one disqualified; byReason as the reason code reads, byStage the furthest step reached by then), " +
        "nurtured (byStage), each lead read as it stood when its cycle ended, so a lead deleted or come back since " +
        "changes neither; lost (an opportunity lost in the log, byReason, and byStage the pipeline stage the move " +
        "into the lost stage left, or the furthest step it had reached when it was opened already lost; no " +
        "conversion into it) and " +
        "withoutDiscovery (companies whose opportunity started in the period with no discovery sat in its cycle: " +
        "made by hand, from acquisition or a partner, outside the chain). `bookedToSat` is companies that sat over " +
        "companies that booked, in this group; it is not the show rate (meeting_stats). `places` is Now for this " +
        "group: every booked company in exactly one of sat, yetToSit (an upcoming meeting, or Rebook chosen and " +
        "nothing booked), notRecorded (a past meeting with no outcome, or no meeting row to place a company that has " +
        "not left), nurtured, droppedOut (the ways out above), so the " +
        "five add up to booked; noShowNotRebooked is the part of the last two whose last meeting was a no-show. " +
        "`ownerId` is the owner on the row that put the company in the group, `leadSource` that row's lead's. " +
        "`compare` adds each step's count for the period before (the month before a month), at the same age: only " +
        "rows that had happened by its start plus this group's age; `previous` and `change` are null with " +
        "earlierData false when the log does not cover that period. Periods start and end at midnight on the " +
        "business clock. Test records are left out. `drill` names one number and returns its rows " +
        "({key, total, rows: [{id, name, href}]}), exactly as many as it counted: step:<step>, route:<step>, " +
        "dropped_out, dropped_out:reason:<reason>, dropped_out:stage:<step>, nurtured, nurtured:stage:<step>, lost, " +
        "lost:reason:<reason>, lost:stage:<stage>, without_discovery, place:<sat|yet_to_sit|not_recorded|nurtured|" +
        "dropped_out>, no_show_not_rebooked, and with compare previous:step:<step>.",
      inputSchema: {
        ...funnelPeriod,
        startStep: z.enum(MAIN_STEPS).optional().describe("The step that puts a company in the group; default outreach_attempted"),
        compare: z.boolean().optional().describe("Also count the period before, at the same age"),
        drill: z.string().min(1).max(200).optional().describe("One number's rows, e.g. step:discovery_sat or place:yet_to_sit"),
      },
    },
    async (args) => withUntrustedNote({ content: [{ type: "text" as const, text: JSON.stringify(await layer.salesFunnel(args)) }] }),
  );

  server.registerTool(
    "meeting_stats",
    {
      title: "Discovery meetings and outreach numbers",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Count outreach, conversations and discovery meetings in a period, with the show rate, and the booked " +
        "companies still waiting now. " +
        KINDS +
        "`inThePeriod`: outreachAttempts (outbound calls except wrong numbers, emails sent from Fennec, " +
        "mailbox-synced emails we sent and logged LinkedIn messages, to people at leads that were New or Outreach " +
        "attempted at the time and already existed; one per touch), conversations (connected calls, as call_activity counts them: a " +
        "conversation outcome, or connected_call_seconds (default 30) or more of talk where no person chose the outcome or only the phone system's pickup decided it; with people who " +
        "were leads at the time, not yet converted), meetingsBooked " +
        "(the Overview's Outreach line Meetings booked, the same number and rule as outreach_activity's and " +
        "sales_overview's outreach.bookings: every meeting BOOKED in the period, by the day it was agreed, wherever it " +
        "sits, each rebook counting, a reschedule never a new booking, a stage move undone within a minute no move, and a " +
        "lead moved into the meeting-booked stage with no meeting by the day of the move) with `bookings` splitting it total / " +
        "outreach / toPipeline / unattributed (pipeline when, at booking, the person was on an open opportunity or had a " +
        "lead converted, or had another meeting still due; unattributed when they had no lead yet; else outreach), and the " +
        "meetings DATED in the period, by the day each sits, as the Overview's Meetings section and sales_overview's " +
        "meetings count them: meetingsToSit (all but the ones moved to another date, which count on their new date), " +
        "each in exactly one of sat, noShow, cancelled, notRecorded (its time has passed and nobody said what " +
        "happened) and upcoming; missed = noShow + cancelled (did not happen); rescheduled (moved by a person or by " +
        "the calendar) beside them. `showRate` is sat over sat + missed, the meetings with an outcome: one not " +
        "recorded or still to come is left out rather than read as a miss. `now` (the period " +
        "does not apply), in companies, each in its latest cycle: yetToSit, notRecorded (a past meeting with no " +
        "outcome, or a lead still at the meeting-booked stage with none), noShowNotRebooked and " +
        "rebookOverdue (a Rebook with no new meeting after rebook_overdue_days, list_settings). In the period, `ownerId` and `leadSource` are " +
        "the lead's; for Now, the owner and source on the row that started the company's latest cycle, as in " +
        "sales_funnel, so a lead handed over since counts for its new owner in the period and its first owner now. " +
        "Periods start and end at midnight on the business clock. Test records are left out. Meetings count once however many " +
        "people attend: rows on one calendar event at one time, or with no event one company at one time, are one meeting, " +
        "and its drill row names them all. `drill` names one " +
        "number and returns its rows ({key, total, rows: [{id, name, href, at, detail?}]}), exactly as many as it counted: " +
        "outreach_attempts, conversations, booked, booked:outreach, booked:pipeline, booked:unattributed (`at` the day booked, " +
        "`detail` the side and the day it sits), to_sit, sat, missed, no_show, " +
        "cancelled, decided (sat and missed), not_recorded, upcoming, rescheduled (`at` the day it sits, `detail` its outcome and the day booked), " +
        "now:yet_to_sit, now:not_recorded, now:no_show_not_rebooked, now:rebook_overdue.",
      inputSchema: {
        ...funnelPeriod,
        drill: z.string().min(1).max(200).optional().describe("One number's rows, e.g. no_show or now:rebook_overdue"),
      },
    },
    async (args) => withUntrustedNote({ content: [{ type: "text" as const, text: JSON.stringify(await layer.meetingStats(args)) }] }),
  );

  server.registerTool(
    "outreach_to_pipeline",
    {
      title: "What the outreach led to",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Report the outreach in a period and the pipeline it led to, as the dashboard's Outreach to " +
        "pipeline, Outreach funnel and by-rep / by-lead-source widgets show it. `total`: touches (outreach touches on the " +
        "channels outreach_channels counts, outreach_activity's attempts), peopleReached (outreach_activity's people.outreach), " +
        "calls (outreach calls) and connected (answered, as call_activity counts one), meetingsBooked (bookings from outreach in " +
        "the period, outreach_activity's booked) and meetingsHeld (meetings dated in the period that sat, sales_overview's " +
        "meetings.sat): the Overview's own numbers for the same dates and rep. Then opportunities: those created within " +
        "attributionDays (outreach_credit_days, default 30) days after an outreach touch in the period by a rep on the same contact or company, or on the lead " +
        "converted into it, each counted once against the earliest such touch, whose rep and lead source it counts for; so one " +
        "opened up to that many days after the period still counts (opportunitiesUntil). pipeline is their value and wonValue the won " +
        "ones', one entry per currency (never added together). `funnel` is the same steps from touches to won, each with its " +
        "rate over the step before. `opportunityList` names each opportunity and the touch it counts against. With groupBy " +
        "rep or leadSource, `groups` holds the same figures per rep or per lead source (the person's latest lead's), each as " +
        "the period filtered to it; rows with nothing are left out. ownerIds, leadSources and country narrow every figure as " +
        "the dashboard's filters do (a few reps together, a few lead sources, any of the countries: a touch is its person's " +
        "country, a meeting its lead's and an opportunity its own, as run_report's country field says them). Periods start " +
        "and end at midnight on the business clock. Test records are left out.",
      inputSchema: {
        preset: funnelPeriod.preset,
        from: funnelPeriod.from,
        to: funnelPeriod.to,
        ownerIds: z.array(z.string().min(1).max(64)).min(1).max(30).optional().describe("The reps whose numbers, together: user ids from list_users"),
        leadSources: z.array(z.string().min(1).max(200)).min(1).max(50).optional().describe("Values of the lead source list (list_fields lead), any of them"),
        country: z
          .array(z.string().refine((code) => COUNTRY_KEYS.includes(code), "send ISO country codes (GB, ZA…) or unknown"))
          .min(1)
          .max(COUNTRY_KEYS.length)
          .optional()
          .describe("ISO country codes (GB, ZA…) or unknown, any of them"),
        groupBy: z.enum(["rep", "leadSource"]).optional().describe("Also the same figures per rep or per lead source"),
      },
    },
    async (args) => withUntrustedNote({ content: [{ type: "text" as const, text: JSON.stringify(await layer.outreachToPipeline(args)) }] }),
  );
}
