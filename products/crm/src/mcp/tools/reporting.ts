import type { CrmReadLayer } from "../server";
import { CALL_OUTCOME_KEY, CONNECTED_CALL_RULE, jsonContent, periodDays, periodFrom, periodTo, withoutLongText } from "../tool-kit";
import { withUntrustedNote } from "../untrusted";
import { callDirection } from "@/db/schema";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";

/** Reporting reads (read-only). */
export function registerReportingReads(server: McpServer, crm: CrmReadLayer): void {
  server.registerTool(
    "leads_funnel",
    {
      title: "Leads funnel",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Report the leads CAPTURED in a period, bucketed by where they stand today: in progress " +
        "(split by stage: the working stages, then nurture, a parked lead that is not decided), converted, disqualified, the convert rate, and the " +
        "'why we lose leads' disqualify-reason breakdown. This is a capture cohort; a " +
        "lead converted this week counts towards the period it ARRIVED in, so these are " +
        "NOT counts of what happened in the window. `top_of_funnel` is event-dated but " +
        "counts calls, meetings and deals created; `lead_decisions` counts lead " +
        "conversions and disqualifications by the date they happened. The period starts at " +
        "midnight on the business clock: periodDays back, or from/to.",
      inputSchema: { periodDays, from: periodFrom, to: periodTo },
    },
    async ({ periodDays: p, from, to }) => jsonContent(await crm.leadsFunnel(p, { from, to })),
  );

  server.registerTool(
    "lead_decisions",
    {
      title: "Lead decisions",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Report the leads CONVERTED or DISQUALIFIED in a period, dated by the decision " +
        "(qualified_at / disqualified_at) however long ago the lead was captured: the " +
        "event-dated twin of `leads_funnel`. The window starts at midnight, business " +
        "time, on the day `periodDays` ago (returned as `since`) and ends now. Returns " +
        "converted, disqualified, the convert rate, the disqualify-reason breakdown, and " +
        "`capturedEarlier`: how many of these were captured before `leads_funnel`'s " +
        "window for the same periodDays, so that tool does not count them. Counts " +
        "decisions that still stand: a lead taken off its opportunity with " +
        "`remove_deal_contact` is no longer converted, and a deleted lead is gone, so " +
        "both drop out of past periods too. from/to (business dates) win over periodDays, as Reports picks them.",
      inputSchema: { periodDays, from: periodFrom, to: periodTo },
    },
    async ({ periodDays: p, from, to }) => jsonContent(await crm.leadDecisions(p, { from, to })),
  );

  server.registerTool(
    "sales_cycle_times",
    {
      title: "Sales cycle times",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Report the sales cycle in days, as Reports → Sales cycle shows it. The clock starts " +
        "when the lead behind an opportunity entered the meeting-booked stage (else the meeting-held one, " +
        "else the opportunity's opening, for one with no discovery behind it) and stops when " +
        "it closed. Over the opportunities CLOSED in the period: `won` and `lost` each give " +
        "count, avgDays and medianDays from the start to the close, and `fromOpening`, how " +
        "many of them were timed from their opening; `steps` gives each step in order (the " +
        "lead's meeting-booked and meeting-held steps (keyed discovery_booked and discovery_sat), then each pipeline's open stages by " +
        "stage id, with `pipeline`) with the won and lost count, avgDays and medianDays " +
        "spent in it, every visit added up, over the ones that reached it; `closed` lists " +
        "them, latest first, with `start`, `totalDays` and the days in each step they reached. " +
        "`open` is every open opportunity NOW, the longest in its stage first: `inStageDays`, " +
        "`usualDays` (the median days the closed ones spent in that stage; null when none " +
        "reached it) and `cycleDays` so far. Time outside the steps (back at Contacted after a " +
        "no-show) counts only in the totals. Moves undone within a minute or marked a mistake, " +
        "and test records, are left out; days are calendar days. The period starts at " +
        "midnight on the business clock: periodDays back, or from/to.",
      inputSchema: { periodDays, from: periodFrom, to: periodTo },
    },
    async (input) => jsonContent(await crm.salesCycleTimes(input)),
  );

  server.registerTool(
    "funnel_for_pipeline",
    {
      title: "Pipeline funnel",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Report the stage-by-stage deal funnel for one pipeline over a period. openCount and " +
        "values are the OPEN deals in each stage right now (a closing stage reads 0); " +
        "enteredInPeriod counts deals that entered the stage since business midnight periodDays ago. Stage value is " +
        "an array of {currency, valueCentimes}; two currencies are never summed.",
      inputSchema: {
        pipelineSlug: z
          .string()
          .optional()
          .describe("Pipeline slug, from list_pipelines; omit for the default pipeline (default_pipeline setting)"),
        periodDays,
      },
    },
    async ({ pipelineSlug, periodDays: p }) => jsonContent(await crm.funnelForPipeline(pipelineSlug, p)),
  );

  server.registerTool(
    "source_breakdown",
    {
      title: "Source breakdown",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Count where business came from over a period, with won value per currency " +
        "({currency, valueCentimes}, never summed across them). By default (by: channel) each row " +
        "is an intake channel and counts the CONTACTS created in the period: " +
        "{source, contacts, deals, won, lost, wonValues}. by: leadSource groups the LEADS captured " +
        "in the period by lead source, every spelling of one source together, \"-\" for none: " +
        "{leadSource, asTyped, leads, deals, won, lost, wonValues}; a deal counts only for the lead " +
        "it was converted from, never for a person attached to it later.",
      inputSchema: {
        periodDays,
        from: periodFrom,
        to: periodTo,
        by: z.enum(["channel", "leadSource"]).optional().describe("What to group by (default channel)"),
      },
    },
    async ({ periodDays: p, by, from, to }) => jsonContent(await crm.sourceBreakdown(p, by, { from, to })),
  );

  server.registerTool(
    "leads_trend",
    {
      title: "Leads trend",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: "Chart the weekly captured-vs-converted lead trend, gap-filled so empty weeks appear.",
      inputSchema: {
        weeks: z.number().int().min(1).max(52).optional().describe("Weeks back (default 8)"),
      },
    },
    async ({ weeks }) => jsonContent(await crm.leadsTrend(weeks)),
  );

  server.registerTool(
    "responsiveness",
    {
      title: "Responsiveness",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Measure how fast the team answers new leads over a period: the median hours " +
        "to first response, how many leads met and breached the first-response SLA " +
        "(answered by its first-response task's due: the close of business list_settings first_response_business_days " +
        "business days on, one unless the team changed it, on business_hours), " +
        "and the open overdue first-response tasks per owner. from/to (business dates) win over periodDays.",
      inputSchema: { periodDays, from: periodFrom, to: periodTo },
    },
    async ({ periodDays: p, from, to }) => jsonContent(await crm.responsiveness(p, { from, to })),
  );

  server.registerTool(
    "call_activity",
    {
      title: "Call activity",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Report VoIP call metrics over a look-back window: calls (both directions unless " +
        "`direction` is set; dials when it is outbound), connected, connection rate, talk " +
        "time on answered calls, meetings booked, dial→meeting / connected→meeting " +
        "conversion, and the outcome breakdown. Scope to one rep with ownerId; omit for " +
        "the whole team. `outreach` splits the window's outbound calls as sales_overview's calls does " +
        "(total, made = outreach, toPipeline, unattributed; connected and talk over outreach calls only): " +
        "a call counts on the side its person stood on when it was made, outreach for a lead at the start, attempted, " +
        "reached, parked or disqualified stage, pipeline from the meeting-booked stage on or for anyone on an " +
        "opportunity, unattributed for nobody matched or a person with no lead yet. meetingsBooked is every booking " +
        "in the window by the day it was booked (leads reaching the meeting-booked stage, as Lead progress counts them, once however " +
        "many people attend); outreachBookings the Overview's Outreach line \"Meetings booked (outreach)\" (by the day booked, " +
        "whenever they sit; booked from outreach when the person was on no open opportunity and had no other meeting still due). " +
        "No call filter narrows either. Both conversions divide outreachBookings by the window's outreach " +
        "dials and their answered ones. " + CONNECTED_CALL_RULE,
      inputSchema: {
        periodDays,
        from: periodFrom,
        to: periodTo,
        ownerId: z.string().optional().describe("Scope to one rep's calls (usr_…), from list_users"),
        outcome: CALL_OUTCOME_KEY().optional().describe("Filter the tiles to one outcome, a key from list_picklists call_outcome"),
        direction: z.enum(callDirection.enumValues).optional(),
        campaign: z.string().optional().describe("Dialer campaign name, as the phone system reported it"),
      },
    },
    async ({ periodDays: p, from, to, ownerId, outcome, direction, campaign }) =>
      jsonContent(
        await crm.callActivity({
          periodDays: p,
          from,
          to,
          ownerId,
          outcome,
          direction,
          campaign,
        }),
      ),
  );

  server.registerTool(
    "list_meetings",
    {
      title: "List meetings",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List Arctic-captured meetings over a look-back window, newest first; matched " +
        "to a contact or not. Each carries title, platform, attendees, matched " +
        "contacts, the summary TL;DR and the Arctic link; the AI notes and the " +
        "transcript only with includeTranscript (they are long; page small when you " +
        "ask for them). This is the one place meetings with unknown attendees surface " +
        "(they never create a contact, so they're not on any timeline). Returns " +
        "{ rows, total, … }: walk `offset` up in steps of `limit` until offset >= total.",
      inputSchema: {
        periodDays,
        from: periodFrom,
        to: periodTo,
        limit: z.number().int().min(1).max(100).optional().describe("Max meetings (default 25)"),
        offset: z.number().int().min(0).optional().describe("Meetings to skip, for the next page"),
        query: z.string().max(200).optional().describe("Free text over the whole meeting: title, attendees, notes, transcript"),
        includeTranscript: z
          .boolean()
          .optional()
          .describe("Also return each meeting's AI notes and full transcript (default false)"),
        linked: z
          .boolean()
          .optional()
          .describe(
            "true = only meetings matched to a CRM contact; false = only the unmatched " +
              "ones (the queue create_lead_from_meeting exists for). Omit for both.",
          ),
        platform: z
          .string()
          .optional()
          .describe("Arctic's platform string, e.g. \"zoom\", \"google_meet\", \"teams\"."),
      },
    },
    async ({ periodDays: p, from, to, limit, offset, query, linked, platform, includeTranscript }) => {
      const result = await crm.listMeetings({ periodDays: p, from, to, limit, offset, query, linked, platform });
      return withUntrustedNote(jsonContent(includeTranscript ? result : withoutLongText(result)));
    },
  );

  server.registerTool(
    "list_recent_calls",
    {
      title: "List recent calls",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List the individual calls behind call_activity, newest first; every logged " +
        "dial except calls to or about a test record (set_test_record), including the " +
        "ones from numbers that match no contact (contactId null). " +
        "Each row: id, direction, number, contact, via (which of their numbers the call " +
        "reached: mobile, direct, hq or company; null when not known), outcome, connected (a conversation, as call_activity counts one), talk time, the " +
        "agent, the recording URL and where transcription stands. The AI notes and the " +
        "transcript only with includeTranscript; get_call reads one call in full. " +
        "Returns { rows, total }: walk `offset` up in steps of `limit` until offset >= total.",
      inputSchema: {
        periodDays: z.number().int().min(1).max(365).optional().describe("Look-back window in days (default 30)"),
        from: periodFrom,
        to: periodTo,
        ownerId: z.string().optional().describe("One rep's calls (usr_…), from list_users"),
        outcome: CALL_OUTCOME_KEY().optional(),
        direction: z.enum(callDirection.enumValues).optional(),
        query: z.string().max(200).optional().describe("Free text over contact name, number, agent, notes and transcript"),
        limit: z.number().int().min(1).max(100).optional().describe("Max calls (default 25)"),
        offset: z.number().int().min(0).optional().describe("Calls to skip, for the next page"),
        includeTranscript: z
          .boolean()
          .optional()
          .describe("Also return each call's AI notes and transcript (default false)"),
      },
    },
    async ({ includeTranscript, ...args }) => {
      const result = await crm.listRecentCalls(args);
      return withUntrustedNote(jsonContent(includeTranscript ? result : withoutLongText(result)));
    },
  );
}
