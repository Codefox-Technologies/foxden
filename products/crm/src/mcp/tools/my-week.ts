import type { CrmWriteLayer } from "../server";
import { CONNECTED_CALL_RULE, OUTREACH_SIDE_RULE, jsonContent } from "../tool-kit";
import { STAGE_PARTS } from "@/modules/leads/progression";
import { OVERVIEW_DRILLS } from "@/modules/reporting/overview-drill";
import { COUNT_MODES } from "@/modules/reporting/overview-progress";
import { PERIOD_VIEWS } from "@/modules/reporting/period-views";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";

/** My Week: the key owner's own week. */
export function registerMyWeekTools(server: McpServer, write: CrmWriteLayer): void {
  // --- My Week: the key owner's own week, the screen they land on after sign-in.
  //     On the write layer like list_activity, because that layer is the one
  //     built per request with the caller's id — the read layer knows nobody. ---
  server.registerTool(
    "sales_overview",
    {
      title: "Sales overview",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: "Report the Overview's numbers. Now (the dates do not apply): open pipeline by stage with stage-weighted value and a commission estimate (expected_commission_pct of the weighted value, list_settings; commissionPct says which, and both are null while no rate is set), leadsToDate, every lead at every stage it has reached to date (`since`: the earliest record; `parts`: per stage, where the leads that reached it are now, the Overview card's line under each stage, each lead in exactly one part so they sum to the stage's count: here (at it now), further (reached or stands at a later step of the lead stages in list_lead_stages' order, up to converted), dropped (disqualified without going further), no_show, nurture, back (moved back to an earlier step) and reopened (out of a side stage such as disqualified, working again)), and leadInventory, every lead once at its status now (converted and disqualified included; its no_show bucket is booked or nurtured leads whose latest meeting is a confirmed no-show). Converted counts opportunities everywhere: only the first lead converted into a real opportunity counts there. In the period: outreach calls and sent emails, meetings (the Overview's Meetings section: every discovery meeting DATED in the period, by the day it sits, never the day it was booked, so a meeting booked today for three months ahead counts in the period holding its date; a meeting counts once however many people attend, people on one calendar event at one time, or with no event one company at one time, being one meeting; `period` the dates it read; meetingsToSit: all of them but the ones moved to another date (rescheduled by a person or by the calendar, which count on their new date), each in exactly one of sat, missed (did not happen: noShow + cancelled), notRecorded (its time has passed and nobody said what happened) and upcoming (still to come); rescheduled beside them; showRate: sat out of sat + missed, the meetings with an outcome, so a meeting not recorded or still to come is left out rather than read as a miss; previousMeetings: the same for as many working days just before the dates (the days of business_week, public holidays left out: on a Monday to Friday week, Monday and Tuesday against the Thursday and Friday before): meetingsToSit over all of them (`toSitPeriod`), the outcomes and showRate over them up to the same point as now (`period`, as period_report's comparison), so dates half gone are not set against whole ones; unrecordedMeetings: the notRecorded meetings), leadProgress (leads with a step in the period, `reached` per mode), and per pipeline its movement in opportunities, never in people: added (opened), moved (cumulative: each move between stages; distinct: opportunities whose stage changed), won and lost (closed and still so) with values, losses by stage, and each open stage's inPeriod. `mode` cumulative (default): a lead or opportunity counts at every stage it reached in the period; distinct: once, at the last stage it reached there. Money stays per currency. Managers and members who see the team (list_users seesTeam) can omit ownerId for the team or name any rep; other members always see their own. paper: each step a document writes that a pipeline lists (list_milestone_steps: <kind>_sent and <kind>_signed), with its label and how many in the period, one document per opportunity at its first record, however it was recorded (Fennec's agreements sent from Fennec or from Corsac, or marked on the opportunity by hand); drill paper with stage the step lists them. Booking rates (bookingRates) are outreach's: outreach.booked over calls.made (booked per dial) and over calls.connected (booked per answered call), activity ratios, not attributed conversions. " + OUTREACH_SIDE_RULE + " calls: total, made (outreach dials, what the calling targets count), toPipeline and unattributed; connected, connectRate, totalTalkSecs and avgTalkSecs (talk on answered calls) are outreach calls only. " + CONNECTED_CALL_RULE + " emails: sent (every email, once however many people it went to; pipeline when any recipient is, else outreach when any is), outreach, toPipeline, unattributed, and noSender (no recorded sender, team total only). outreach: counted (the channels outreach_channels counts) and attempts (outreach touches on them), channels (calls, emails and linkedin each split total / outreach / toPipeline / unattributed), people (approached: distinct people touched on the counted channels in the period on either side, people with only unattributed touches left out; outreach and pipeline: each of them once, on the side of their latest such touch in the period, so outreach + pipeline = approached; firstContact: their first outbound touch ever, on any channel, by anybody, is in the period; followUp: the rest, so firstContact + followUp = approached too), days and weeks (outreach touches per working day, days off business_week and public holidays left out unless something was sent on one, and per week from the day business_week_start names), workingDays with perDay and perWeek averages, and bookings: the Overview's Outreach line Meetings booked, every meeting BOOKED in the period, by the day each was booked (the day its meeting was agreed, or the move into the meeting-booked stage when no meeting records it), wherever the meeting sits, each meeting once however many of its people were booked and each booking once (a rebook after a meeting fell through is one; a reschedule is the meeting it moved, never a new one; a meeting known only from having happened is none), split total / outreach / toPipeline / unattributed as the calls are: pipeline when, at booking, the person was on an open opportunity or had a lead converted, or had another meeting in the Meetings box still due (booked before it, starting after it, not decided by then); unattributed when they had no lead yet (an inbound booking); else outreach, so a lead whose stage still says meeting booked from a booking that fell through books from outreach again. A lead moved into the meeting-booked stage with no meeting is sided by its stage then (on an opportunity: pipeline). Bookings are sided by what was live when booked; calls, emails and messages by the lead's stage. booked = bookings.outreach, what the booking rates count; previousBookings: the same split for the same working days just before, up to the same point as now, with its `period`; netNewLeads: net-new leads processed, the people whose first outbound touch since they became a lead (an outbound call, an email sent from Fennec or synced from a mailbox as sent, or a logged LinkedIn message, on a channel outreach_channels counts (default calls and emails), by anybody, whatever its outcome) falls in the period and was on the outreach side, each person once as the lead they had then; a touch before they had a lead is not lead processing, and a person first touched in the pipeline is never net-new; with ownerId, the ones whose first touch was that rep's (a call's rep, an email's sender, a message's logger); previousNetNewLeads: its count for the same working days just before, up to the same point as now, with its `period`. Test records are left out. `drill` lists the records behind one number: lead_stage (with stage, leadSource, region), leads_to_date (the same, to date; the dates do not apply; with stage and part, only that part of the stage, so stage discovery_booked part dropped lists the leads booked who were disqualified without sitting), meetings_to_sit, meetings_sat, meetings_no_show (missed), meeting_outcomes (sat and missed, the show rate's meetings), meetings_not_marked and meetings_to_come list the meetings dated in the period, one row per meeting naming its people, `at` the day it sits and `detail` its outcome and the day it was booked; deal_stage, added and moved (with pipeline, and stage for deal_stage) follow `mode`; won and lost (with pipeline) list the opportunities closed won or lost in the dates, and each lost row carries fromStage, the stage it sat in before Closed lost from its audited stage moves (null when none was recorded), with byStage counting how many fell off from each stage over every row; calls and connected_calls list the outreach calls (all, answered), pipeline_calls and unattributed_calls the other sides, all_calls every one; emails lists every email, outreach_emails, pipeline_emails and unattributed_emails one side; linkedin and outreach_/pipeline_/unattributed_linkedin the same for LinkedIn; outreach_attempts the outreach touches on the counted channels; people_approached the people, people_outreach and people_pipeline each side of them, first_contacts and follow_ups the same people by first contact; net_new_leads the net-new leads processed, one row per lead, `at` its first touch and `detail` that touch's kind (call, email or LinkedIn message); bookings the meetings booked, outreach_bookings, pipeline_bookings and unattributed_bookings one side of them, one row each naming its people, `at` the day it was booked and `detail` its side and the day it sits; leads_captured lists the leads captured in the dates (leads_funnel's total) and leads_decided those converted or disqualified in them (lead_decisions), each narrowed by stage to in_progress, converted or disqualified.",
      inputSchema: {
        drill:z.enum(OVERVIEW_DRILLS).optional().describe("Open the individual records behind this metric"),
        mode:z.enum(COUNT_MODES).optional().describe("cumulative (default): counted at every stage reached in the period; distinct: once, at the last stage reached"),
        pipeline:z.string().optional().describe("Pipeline slug, for deal_stage, added, moved, won, lost and pipeline drills"), stage:z.string().optional().describe("Stage slug for deal_stage and pipeline; lead stage (lead status, or no_show) for lead_stage; in_progress, converted or disqualified for leads_captured and leads_decided"),
        part:z.enum(STAGE_PARTS).optional().describe("leads_to_date with stage only: one part of the stage, as leadsToDate.parts names it"),
        leadSource:z.string().optional().describe("lead_stage and leads_to_date only: a lead source key, as leadInventory groups name it"), region:z.string().optional().describe("lead_stage and leads_to_date only: a region, as leadInventory groups name it"),
        limit:z.number().int().min(1).max(200).optional(), offset:z.number().int().min(0).optional(),
        ownerId: z.string().optional().describe("Rep id (usr_…) from list_users; managers and members who see the team (list_users seesTeam) may omit it for the team or name any rep"),
        periodDays: z.number().int().min(1).max(3650).optional(),
        from: z.string().optional().describe("Inclusive business date YYYY-MM-DD"),
        to: z.string().optional().describe("Inclusive business date YYYY-MM-DD"),
      },
    },
    async (input) => jsonContent(await write.salesOverview(input)),
  );

  server.registerTool(
    "outreach_activity",
    {
      title: "Outreach activity",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Report outreach for a period, as the Overview's Outreach section shows it: calls (total, made = outreach dials, " +
        "toPipeline, unattributed; connected, connectRate and talk over outreach calls only), then counted (the channels " +
        "the outreach_channels setting counts) and attempts (outreach touches on them), channels (calls, emails and linkedin " +
        "each split total / outreach / toPipeline / unattributed), people (approached on either side, split outreach / pipeline by " +
        "each person's latest touch, and firstContact / followUp), days and " +
        "weeks (outreach touches per working day, days off business_week and public holidays left out unless something was sent on one, and per week from the day business_week_start names), workingDays with perDay and perWeek averages, " +
        "netNewLeads: net-new leads processed, the people whose first outbound touch since they became a lead (an outbound call, an email sent from Fennec or synced from a mailbox as sent, or a logged LinkedIn message, on a channel outreach_channels counts (default calls and emails), by anybody, whatever its outcome) falls in the period and was on the outreach side, each person once as the lead they had then; a touch before they had a lead is not lead processing, and a person first touched in the pipeline is never net-new; with ownerId, the ones whose first touch was that rep's (a call's rep, an email's sender, a message's logger), " +
        "and bookings: the Overview's Outreach line Meetings booked, every meeting BOOKED in the period, by the day each was booked (the day its meeting was agreed, or the move into the meeting-booked stage when no meeting records it), wherever the meeting sits, each meeting once however many of its people were booked and each booking once (a rebook after a meeting fell through is one; a reschedule is the meeting it moved, never a new one; a meeting known only from having happened is none), split total / outreach / toPipeline / unattributed as the calls are: pipeline when, at booking, the person was on an open opportunity or had a lead converted, or had another meeting in the Meetings box still due (booked before it, starting after it, not decided by then); unattributed when they had no lead yet (an inbound booking); else outreach, so a lead whose stage still says meeting booked from a booking that fell through books from outreach again. A lead moved into the meeting-booked stage with no meeting is sided by its stage then (on an opportunity: pipeline). Bookings are sided by what was live when booked; calls, emails and messages by the lead's stage. booked = bookings.outreach, what the booking rates count (the meetings dated in the period are sales_overview's meetings). " + OUTREACH_SIDE_RULE +
        " sales_overview carries the same numbers with everything else, and its drills (calls, outreach_emails, " +
        "outreach_bookings, first_contacts, net_new_leads and the rest) list the records behind them. Test records are left out. " +
        "Managers and members who see the team (list_users seesTeam) can omit ownerId for the team or name any rep; other members always see their own. " + CONNECTED_CALL_RULE,
      inputSchema: {
        ownerId: z.string().optional().describe("Rep id (usr_…) from list_users; managers and members who see the team (list_users seesTeam) may omit it for the team or name any rep"),
        periodDays: z.number().int().min(1).max(3650).optional(),
        from: z.string().optional().describe("Inclusive business date YYYY-MM-DD"),
        to: z.string().optional().describe("Inclusive business date YYYY-MM-DD"),
      },
    },
    async (input) => jsonContent(await write.outreachActivity(input)),
  );

  server.registerTool(
    "call_target_progress",
    {
      title: "Calling target progress",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Report calling targets against live outreach calls, as the Overview's strip shows them: per scope, " +
        "day and week (from the day business_week_start names, on the business calendar) each with target, actual and left (calls still to " +
        "make). Actual counts the calls sales_overview counts in calls.made. A scope is the team (ownerId null, " +
        "counting everybody's calls) or one rep. Without a weekly target, week.target is the daily one times " +
        "week.workingDays (the days of business_week less public holidays) and week.targetFrom is \"day\" (\"week\" when set, null " +
        "when neither is). week.daysMet counts the working days so far (week.workingDaysSoFar, today included) " +
        "that reached the daily target. A target that is not set is null, and so is the day's on a closed day " +
        "(workingDay false). Each scope's measures lists every measure target set for it (set_target with a " +
        "measure) with its actual over the period it is set for, counted by run_report, and left and met. " +
        "Managers and members who see the team (list_users seesTeam) get the team and every rep with a target, " +
        "or one with ownerId; other members always get their own.",
      inputSchema: {
        ownerId: z.string().optional().describe("Rep id (usr_…) from list_users; managers and members who see the team may omit it for every scope"),
      },
    },
    async (input) => jsonContent(await write.callTargetProgress(input)),
  );

  server.registerTool(
    "period_report",
    {
      title: "Period report",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Report one of the Reports page's views of a period, each read off the Overview's own numbers (sales_overview, " +
        "cumulative), so its totals match the Overview's for the same dates and rep. comparison: each measure (calls: " +
        "outreach calls; answered; emails: outreach emails; linkedin: outreach LinkedIn messages, as outreach.channels.linkedin.outreach; booked and bookedPipeline: meetings booked in the dates, by the day booked, from outreach and in the pipeline, as outreach.bookings; sat: meetings dated in the dates that sat, as meetings.sat; each meeting once however many people attend; newLeads and converted from leadProgress; opened, " +
        "moves, won and lost summed over the pipelines) for the dates and for the same number of working days just before them " +
        "(the days of business_week, public holidays left out: on a Monday to Friday week, Monday and Tuesday against the Thursday and Friday before), cut to " +
        "the time that has passed in the dates, with the connect rate and outreach calls per booking from outreach each side. pipeline_flow: per " +
        "pipeline, every opportunity from its stage when the dates began (or opened / reopened in them) to its stage " +
        "when they ended (or won / lost), as start and end nodes and links naming the opportunities; a ledger where " +
        "openAtStart + opened + reopened - won - lost = openAtEnd; and per open stage, of those that reached it in the " +
        "dates, how many got further, stayed, moved back or fell off. lead_flow: the leads with a step in the dates, rung " +
        "by rung (the lead stages from the start one to converted, by key, as list_lead_stages gives them): reached (the " +
        "Overview's Lead progress), then further, out (disqualified since) and stayed; and the same rungs per lead source " +
        "and per region. call_rhythm: outbound calls by working day (days off business_week and public holidays left out unless a call was made on one; netNew = outreach, toPipeline and unattributed, as " +
        "sales_overview splits them: on the side the person stood on when called), outreach calls by weekday (1 Monday) " +
        "and hour on the business clock, and per rep. Test records " +
        "are left out. Managers and members who see the team (list_users seesTeam) can omit ownerId for the team or name any rep; other members always see their own. " + CONNECTED_CALL_RULE,
      inputSchema: {
        view: z.enum(PERIOD_VIEWS).describe("Which view: comparison, pipeline_flow, lead_flow or call_rhythm"),
        ownerId: z.string().optional().describe("Rep id (usr_…) from list_users; managers and members who see the team (list_users seesTeam) may omit it for the team or name any rep"),
        periodDays: z.number().int().min(1).max(3650).optional(),
        from: z.string().optional().describe("Inclusive business date YYYY-MM-DD"),
        to: z.string().optional().describe("Inclusive business date YYYY-MM-DD"),
      },
    },
    async (input) => jsonContent(await write.periodReport(input)),
  );

  server.registerTool(
    "my_week",
    {
      title: "My week",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Show your own week, as the My Week screen shows it: open tasks due on each day of this " +
        "business week (from the day business_week_start names, every day present), overdue tasks from before it, tasks " +
        "completed and calls made so far this week against the same point last week, open deals " +
        "per working pipeline stage, deals going cold, and pipeline value per currency. Always " +
        "scoped strictly to the key's owner. Unassigned tasks and deals are excluded.",
      inputSchema: {},
    },
    async () => jsonContent(await write.myWeek()),
  );
}
