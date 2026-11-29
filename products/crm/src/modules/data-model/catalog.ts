import { isNull, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import {
  activities,
  activityKind,
  callDirection,
  calls,
  companies,
  contacts,
  contactSource,
  deals,
  dealStatus,
  leads,
  partnerLeads,
  partners as partnerRows,
  partnerStatus,
  tasks,
} from "@/db/schema";
import { connectedCallSql } from "@/modules/leads/call-outcomes";
import { validAudit } from "@/modules/leads/progression-sql";
import { legacyDiscoverySql, stageSql } from "@/modules/leads/stage-sql";
import { MEETING_OUTCOMES, NOT_RECORDED_HOURS_SQL } from "@/modules/meetings/rules";
import { emailKey, emailSender, linkedinSent, outboundEmail } from "@/modules/reporting/sent-emails";
import type { TaskKind, TaskSlaKind } from "@/modules/tasks/service";
import { geoFields } from "./geo";
import { LEAD_LADDER, requiredRule } from "./required-fields";

/**
 * One description of every record type's built-in fields.
 *
 * Settings → Customize draws its Fields view from it, `list_fields` answers
 * agents from it, and the report engine and the list filters take their
 * whitelist from it, so a field is named, typed and explained once.
 *
 * Labels and notes are English here rather than message keys, the way the
 * settings registry's labels and `describe_instance`'s rows are: the MCP
 * process runs from `src` and its image carries no `messages/` directory
 * (Dockerfile), so a key would be all an agent ever read. Every reader passes
 * them through `renameLead`, which is what puts them in the instance's word
 * for a lead on the page and over MCP alike.
 *
 * Nothing here is configurable: these are the columns Fennec ships with.
 * Custom fields, option lists and stages are rows of their own and join the
 * same answers beside these.
 */

export const OBJECT_KEYS = ["lead", "contact", "company", "deal", "task", "call", "activity", "meeting", "touch", "partner", "partner_lead"] as const;
export type ObjectKey = (typeof OBJECT_KEYS)[number];

/** The record types with a page under Settings → Customize. The others are there for reports. */
export const CUSTOMIZABLE = ["lead", "contact", "company", "deal"] as const satisfies readonly ObjectKey[];

export type FieldType =
  | "text"
  | "textarea"
  | "number"
  | "money"
  | "date"
  | "datetime"
  | "checkbox"
  | "select"
  | "multiselect"
  | "url"
  | "email"
  | "phone"
  // References: what the value points at, which is also how a report labels it.
  | "user"
  | "contact"
  | "company"
  | "brand"
  | "partner"
  | "pipeline"
  | "stage"
  | "currency"
  // An admin's link to one other record (Corwin): its id; the field names which type.
  | "relation";

export interface BuiltinField {
  /** The stable id: what `list_fields`, the report engine and Customize call it. Never renamed. */
  key: string;
  /** What people see, in English; readers rename the lead word. */
  label: string;
  type: FieldType;
  /** A constant expression, never built from input. */
  column: AnyPgColumn | SQL;
  /** Money whose currency is not the record's own: the expression holding it (an admin's money field). */
  currency?: SQL;
  /** The option list behind a dropdown: "lead_source", "lead.status", … */
  list?: string;
  /** A fixed code list instead: the channel, a deal's status, a call's outcome. */
  closed?: readonly string[];
  /** What each closed value is called, where the code's words are not enough: a custom dropdown's option labels. */
  labels?: Readonly<Record<string, string>>;
  /** What the report engine may do with it. */
  report?: { group?: true; filter?: true; measure?: true; date?: true; distinct?: true };
  /** Why the row is the way it is, where a person would otherwise guess wrong. English, like `label`. */
  note?: string;
  /** Present only while this is true: the module or integration the field belongs to. */
  gate?: () => boolean;
  /**
   * An admin may hide it (Corwin, `hidden_fields`). Opt-in: a field is
   * offered only once every page, form and list that draws it asks
   * `fieldShown`. Names, stages, owners, money and what a flow needs are never.
   */
  hideable?: true;
  /**
   * An admin may require it (Corwin, `required_fields`): every create
   * and edit form draws it and every write path can fill it. Opt-in, as above.
   */
  requirable?: true;
}

export interface ObjectDef {
  /** The plural people see, in English; readers rename the lead word. */
  label: string;
  /** Its table, or for a record type made of several (a touch, a meeting) a subquery under its own name. */
  table: PgTable | SQL;
  /** Whose record it is, for "mine" in a report. */
  owner?: AnyPgColumn | SQL;
  /** Rows every reader leaves out. */
  base?: SQL;
  /**
   * Rows a report leaves out by its own period: `inPeriod(column)` says whether
   * a timestamp falls in the dates the report counts (always, with no dates).
   * For a record that stands in for another only when the other is not in the
   * same dates, as a stage move does for a meeting booking.
   */
  periodRule?: (inPeriod: (column: SQL) => SQL) => SQL;
  /** Present only while this is true: the module the whole record type belongs to (partners). */
  gate?: () => boolean;
  fields: readonly BuiltinField[];
}

/** Group and filter by it. */
const DIM = { group: true, filter: true } as const;
/** Bucket or range by it, and filter by a day. */
const DATE = { date: true, filter: true } as const;
/** Sum or average it, and filter by a number. */
const MEASURE = { measure: true, filter: true } as const;

const partners = () => features.module("partners");
const winBack = () => features.module("winBack");
// Manual calls are logged on every instance and carry neither a dialer
// campaign nor a talk time. Whichever phone system logs the calls (CloudTalk,
// Cape) fills them, so each is offered once a call carries it (REP-12),
// not on one vendor's keys: `noteCallColumns` reads that, and every read of
// the catalogue for people or a report awaits it first.
type CallColumn = "campaign" | "talkTimeSec";
// ponytail: one answer per server process, as the business clock keeps its own; once carried, always carried.
const CARRIED = Symbol.for("fennec.callColumnsCarried");
const carried = globalThis as { [CARRIED]?: Partial<Record<CallColumn, boolean>> };
const callsCarry = (column: CallColumn) => () => carried[CARRIED]?.[column] === true;

/** Whether any call carries a dialer campaign and a talk time, remembered for the gates below. */
export async function noteCallColumns(db: DbOrTx): Promise<void> {
  const known = carried[CARRIED] ?? {};
  if (known.campaign && known.talkTimeSec) return;
  try {
    const [row] = (await db.execute(sql`SELECT
      EXISTS (SELECT 1 FROM ${calls} WHERE ${calls.campaign} IS NOT NULL AND ${calls.campaign} <> '') AS campaign,
      EXISTS (SELECT 1 FROM ${calls} WHERE ${calls.talkTimeSec} > 0) AS talk`)) as unknown as Array<{ campaign: boolean; talk: boolean }>;
    carried[CARRIED] = { campaign: Boolean(row?.campaign), talkTimeSec: Boolean(row?.talk) };
  } catch (err) {
    // A failed look costs the two fields until the next read, never the page.
    console.error("[catalog] could not read which call fields are carried", err);
  }
}

// Mirrored so this file never loads the task service: it is where the values
// live, and catalog.test.ts holds the two copies equal.
const TASK_KINDS = ["call", "email"] as const satisfies readonly TaskKind[];
const TASK_SLA_KINDS = ["first_response", "rebook", "kickoff", "nurture"] as const satisfies readonly TaskSlaKind[];

const CHANNEL_NOTE =
  "How it reached Fennec, set by the system: website, outbound, referral, import or manual. " +
  "The lists call it Channel. Where it came from, such as a trade show or a data provider, is Lead source.";

/**
 * A deal has no channel column: it is its person's. Written against the table
 * names rather than through drizzle's columns, which lose their table
 * qualifier in a single-table query and would bind `id` to the deal's own.
 */
const dealChannel = sql`(SELECT c.source FROM ${contacts} c WHERE c.id = ${deals}.contact_id)`;
/** What /tasks calls a task: done once completed, overdue once its due time has passed. */
const taskStatus = sql`CASE WHEN ${tasks}.completed_at IS NOT NULL THEN 'done' WHEN ${tasks}.due_at < now() THEN 'overdue' ELSE 'open' END`;

/** A timestamp to the millisecond, as `meetingKey` reads `scheduledAt.getTime()`. */
const ms = (at: string) => `floor(extract(epoch FROM ${at}) * 1000)::bigint`;
/** A meeting row that is a booking: with a lead, booked before it sat, and not the new row of a reschedule. */
const booking = (dm: string) => `${dm}.lead_id IS NOT NULL AND ${dm}.booked_at <> ${dm}.scheduled_at
  AND NOT EXISTS (SELECT 1 FROM discovery_meetings moved WHERE moved.rescheduled_to_id = ${dm}.id)`;

/**
 * A meeting (REP-01, Corwin), as the Overview's funnel counts them: a row
 * of the Meetings box per person in it, plus two older ways a meeting was
 * kept. `unit` is the calendar event (`meetingKey`: one event at one time, else
 * one company at one time), so distinct units count a meeting once however
 * many people sat in it. `booked_at` is set on a booking only (`meetingBookings`);
 * `outcome` is the box's, with a moved meeting Rescheduled and one not recorded
 * four hours after its time Not recorded (`shownOutcome`).
 *
 * - A lead marked Discovery sat before the Meetings box kept meetings, with no
 *   sat meeting there: a sat meeting on the day it was marked (`datedMeetings`).
 * - A lead moved into Discovery booked (or straight to sat) from a working stage
 *   with no meeting to say so: a booking on the day it moved. A meeting that
 *   records the booking stands for it instead: one booked by then and still to
 *   come, or (`periodRule`) one of the lead's booked in the report's period.
 *
 * ponytail: a UNION read whole on each report; the dates narrow each branch.
 */
const raw = (text: string) => sql.raw(text);
const MEETINGS = sql`(
  SELECT dm.id, dm.lead_id, dm.contact_id, dm.company_id, l.owner_id, l.lead_source,
    CASE WHEN ${raw(booking("dm"))} THEN dm.booked_at END AS booked_at,
    dm.scheduled_at,
    CASE WHEN dm.outcome = 'rescheduled' OR (dm.outcome IN ('upcoming', 'not_recorded') AND dm.suggested_outcome = 'rescheduled' AND dm.rescheduled_to_id IS NOT NULL) THEN 'rescheduled'
      WHEN dm.outcome = 'upcoming' AND dm.scheduled_at + make_interval(hours => ${raw(NOT_RECORDED_HOURS_SQL)}) <= now() THEN 'not_recorded'
      ELSE dm.outcome END AS outcome,
    CASE WHEN dm.google_event_id IS NOT NULL THEN 'event:' || dm.google_event_id || '@' || ${raw(ms("dm.scheduled_at"))}
      WHEN dm.company_id IS NOT NULL THEN 'company:' || dm.company_id || '@' || ${raw(ms("dm.scheduled_at"))}
      ELSE 'meeting:' || dm.id END AS unit,
    FALSE AS booking_move
  FROM discovery_meetings dm LEFT JOIN leads l ON l.id = dm.lead_id
  UNION ALL
  SELECT 'lead:' || l.id, l.id, l.contact_id, mco.id, l.owner_id, l.lead_source, NULL, l.discovery_completed_at, 'sat',
    CASE WHEN mco.id IS NOT NULL THEN 'company:' || mco.id || '@' || ${raw(ms("l.discovery_completed_at"))} ELSE 'meeting:lead:' || l.id END, FALSE
  FROM leads l LEFT JOIN contacts mct ON mct.id = l.contact_id LEFT JOIN companies mco ON mco.id = COALESCE(l.company_id, mct.company_id)
  WHERE l.discovery_completed_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM discovery_meetings dm WHERE dm.lead_id = l.id AND dm.outcome = 'sat')
  UNION ALL
  SELECT 'move:' || a.id, l.id, l.contact_id, l.company_id, l.owner_id, l.lead_source, a.created_at, NULL, NULL, 'lead:' || l.id, TRUE
  FROM audit_events a JOIN leads l ON l.id = a.entity_id
  WHERE a.entity_type = 'lead' AND a.action = 'lead.stage_changed' AND a.after->>'status' IN (${stageSql("meeting_booked")}, ${stageSql("meeting_held")})
    AND COALESCE(a.before->>'status', ${stageSql("start")}) NOT IN (${legacyDiscoverySql}, ${stageSql("meeting_booked")}, ${stageSql("meeting_held")}, ${stageSql("converted")})
    AND a.after->>'earlierMoveMistake' IS DISTINCT FROM 'true' AND ${validAudit("a")}
    AND NOT EXISTS (SELECT 1 FROM discovery_meetings rec WHERE rec.lead_id = l.id AND rec.booked_at <= a.created_at AND rec.scheduled_at > a.created_at)
) AS "meetings"`;

/**
 * A touch (REP-01, Corwin): an outbound call, an email we sent or a
 * LinkedIn message logged as sent, as the Overview's outreach reads them
 * (`outboundTouches`, `netNewLeads`). An email is a row per person per copy
 * synced; `unit` is the email itself, so distinct units count it once. `by` is
 * a call's rep, an email's sender, a message's logger.
 */
const TOUCHES = sql`(
  SELECT 'calls'::text AS channel, c.id, 'call:' || c.id AS unit, c.contact_id, c.deal_id, c.started_at AS at, c.owner_id AS by, c.external_number AS number
  FROM calls c WHERE c.direction = 'outbound'
  UNION ALL
  SELECT CASE WHEN ${linkedinSent("a")} THEN 'linkedin' ELSE 'emails' END, a.id,
    CASE WHEN ${linkedinSent("a")} THEN 'linkedin:' || a.id ELSE ${emailKey("a")} END,
    a.contact_id, a.deal_id, a.occurred_at, CASE WHEN ${linkedinSent("a")} THEN a.actor_user_id ELSE ${emailSender("a")} END, NULL
  FROM activities a WHERE ${outboundEmail("a")} OR ${linkedinSent("a")}
) AS "touches"`;
const touch = (column: string) => sql.raw(`"touches".${column}`);
const meeting = (column: string) => sql.raw(`"meetings".${column}`);

export const OBJECTS: Record<ObjectKey, ObjectDef> = {
  lead: {
    label: "Leads",
    table: leads,
    owner: leads.ownerId,
    fields: [
      { key: "status", label: "Stage", type: "stage", column: leads.status, list: "lead.status", report: DIM },
      {
        key: "contactId",
        label: "Person",
        type: "contact",
        column: leads.contactId,
        note: "Who the lead is. Their name, email, phones, job title and LinkedIn are contact fields (Customize → Contacts).",
      },
      { key: "companyId", label: "Company", type: "company", column: leads.companyId, requirable: true },
      { key: "ownerId", label: "Owner", type: "user", column: leads.ownerId, report: DIM },
      {
        key: "source",
        label: "Channel",
        type: "select",
        column: leads.source,
        closed: contactSource.enumValues,
        report: DIM,
        note: CHANNEL_NOTE,
      },
      { key: "leadSource", label: "Lead source", type: "select", column: leads.leadSource, list: "lead_source", report: DIM, hideable: true, requirable: true },
      { key: "companySize", label: "Company size", type: "select", column: leads.companySize, list: "company_size", report: DIM, hideable: true, requirable: true },
      { key: "vertical", label: "Vertical", type: "text", column: leads.vertical, report: DIM, hideable: true, requirable: true },
      { key: "location", label: "Region", type: "text", column: leads.location, report: DIM, hideable: true, requirable: true },
      // Bastian: geography in reports, worked out from location and phone numbers (geo.ts).
      ...geoFields("lead"),
      { key: "brandId", label: "Brand", type: "brand", column: leads.brandId, report: DIM },
      { key: "partnerId", label: "Partner", type: "partner", column: leads.partnerId, gate: partners },
      { key: "message", label: "Message", type: "textarea", column: leads.message, hideable: true },
      {
        key: "disqualifiedReasonCode",
        label: "Disqualify reason",
        type: "select",
        column: leads.disqualifiedReasonCode,
        // The instance's list (option_list_items), so a reason an admin adds is reported too (Corwin).
        list: "disqualify_reason",
        report: DIM,
      },
      { key: "disqualifiedReason", label: "Disqualify note", type: "textarea", column: leads.disqualifiedReason },
      { key: "createdAt", label: "Received", type: "datetime", column: leads.createdAt, report: DATE },
      {
        key: "discoveryCompletedAt",
        label: "Meeting held on",
        type: "datetime",
        column: leads.discoveryCompletedAt,
        report: DATE,
        note: "Stamped the first time the lead reaches the meeting-held stage, and kept if it moves back.",
      },
      { key: "qualifiedAt", label: "Converted on", type: "datetime", column: leads.qualifiedAt, report: DATE },
      { key: "disqualifiedAt", label: "Disqualified on", type: "datetime", column: leads.disqualifiedAt, report: DATE },
    ],
  },
  contact: {
    label: "Contacts",
    table: contacts,
    base: isNull(contacts.archivedAt),
    fields: [
      { key: "firstName", label: "First name", type: "text", column: contacts.firstName },
      { key: "lastName", label: "Last name", type: "text", column: contacts.lastName },
      { key: "email", label: "Email", type: "email", column: contacts.email, requirable: true },
      {
        key: "phone",
        label: "Mobile",
        type: "phone",
        column: contacts.phone,
        note: "The number Fennec matches people and incoming calls on. The HQ and direct lines are kept for display.",
        requirable: true,
      },
      { key: "hqPhone", label: "HQ / switchboard", type: "phone", column: contacts.hqPhone },
      { key: "directPhone", label: "Direct line", type: "phone", column: contacts.directPhone },
      { key: "jobTitle", label: "Job title", type: "text", column: contacts.jobTitle, hideable: true, requirable: true },
      { key: "linkedinUrl", label: "LinkedIn URL", type: "url", column: contacts.linkedinUrl, requirable: true },
      { key: "companyId", label: "Company", type: "company", column: contacts.companyId, report: DIM, requirable: true },
      {
        key: "source",
        label: "Channel",
        type: "select",
        column: contacts.source,
        closed: contactSource.enumValues,
        report: DIM,
        note: CHANNEL_NOTE,
      },
      { key: "leadSource", label: "Lead source", type: "select", column: contacts.leadSource, list: "lead_source", report: DIM, hideable: true },
      { key: "companySize", label: "Company size", type: "select", column: contacts.companySize, list: "company_size", report: DIM, hideable: true },
      { key: "vertical", label: "Vertical", type: "text", column: contacts.vertical, report: DIM, hideable: true },
      { key: "location", label: "Region", type: "text", column: contacts.location, report: DIM, hideable: true, requirable: true },
      // Bastian: geography in reports, worked out from location and phone numbers (geo.ts).
      ...geoFields("contact"),
      { key: "partnerId", label: "Partner", type: "partner", column: contacts.partnerId, gate: partners },
      { key: "preferredLanguage", label: "Language", type: "select", column: contacts.preferredLanguage, list: "language" },
      { key: "doNotCall", label: "Do not call", type: "checkbox", column: contacts.doNotCall },
      { key: "emailUnsubscribedAt", label: "Unsubscribed from email", type: "datetime", column: contacts.emailUnsubscribedAt },
      { key: "notes", label: "Notes", type: "textarea", column: contacts.notes },
      { key: "createdAt", label: "Created", type: "datetime", column: contacts.createdAt, report: DATE },
    ],
  },
  company: {
    label: "Companies",
    table: companies,
    owner: companies.accountOwnerId,
    fields: [
      { key: "name", label: "Company name", type: "text", column: companies.name },
      { key: "website", label: "Website", type: "url", column: companies.website, requirable: true },
      { key: "phone", label: "Phone", type: "phone", column: companies.phone, requirable: true },
      { key: "linkedinUrl", label: "Company LinkedIn URL", type: "url", column: companies.linkedinUrl, requirable: true },
      { key: "vertical", label: "Vertical", type: "text", column: companies.vertical, report: DIM, hideable: true, requirable: true },
      { key: "companySize", label: "Company size", type: "select", column: companies.companySize, list: "company_size", report: DIM, hideable: true, requirable: true },
      { key: "location", label: "Region", type: "text", column: companies.location, report: DIM, hideable: true, requirable: true },
      // Bastian: geography in reports, worked out from location and phone numbers (geo.ts).
      ...geoFields("company"),
      { key: "accountOwnerId", label: "Account owner", type: "user", column: companies.accountOwnerId, report: DIM, requirable: true },
      { key: "primaryContactId", label: "Primary contact", type: "contact", column: companies.primaryContactId, hideable: true },
      { key: "decisionMakerId", label: "Decision-maker", type: "contact", column: companies.decisionMakerId, hideable: true },
      { key: "partnerId", label: "Partner", type: "partner", column: companies.partnerId, gate: partners },
      { key: "notes", label: "Notes", type: "textarea", column: companies.notes },
      { key: "createdAt", label: "Created", type: "datetime", column: companies.createdAt, report: DATE },
    ],
  },
  deal: {
    label: "Opportunities",
    table: deals,
    owner: deals.ownerId,
    fields: [
      { key: "title", label: "Title", type: "text", column: deals.title },
      { key: "pipelineId", label: "Pipeline", type: "pipeline", column: deals.pipelineId, report: DIM },
      {
        key: "stageId",
        label: "Stage",
        type: "stage",
        column: deals.stageId,
        report: DIM,
        note: "Each pipeline has its own stages, edited on Settings → Pipelines.",
      },
      {
        key: "status",
        label: "Status",
        type: "select",
        column: deals.status,
        closed: dealStatus.enumValues,
        report: DIM,
        note: "Open until the opportunity is moved to a won or a lost stage.",
      },
      { key: "valueCentimes", label: "Value", type: "money", column: deals.valueCentimes, report: MEASURE, requirable: true },
      { key: "currency", label: "Currency", type: "currency", column: deals.currency, report: DIM },
      { key: "expectedClose", label: "Expected close", type: "date", column: deals.expectedClose, report: DATE, requirable: true },
      // Hideable (DEAL-17), except while the Pulse handoff sends it (`hidden_fields`' check).
      { key: "agreedStartAt", label: "Agreed start", type: "datetime", column: deals.agreedStartAt, hideable: true, requirable: true },
      { key: "contactId", label: "Contact", type: "contact", column: deals.contactId },
      { key: "companyId", label: "Company", type: "company", column: deals.companyId, report: DIM, requirable: true },
      { key: "ownerId", label: "Owner", type: "user", column: deals.ownerId, report: DIM, requirable: true },
      { key: "location", label: "Region", type: "text", column: deals.location, report: DIM, hideable: true, requirable: true },
      // Bastian: geography in reports, worked out from location and phone numbers (geo.ts).
      ...geoFields("deal"),
      {
        key: "source",
        label: "Channel",
        type: "select",
        column: dealChannel,
        closed: contactSource.enumValues,
        report: DIM,
        note: "Its contact's channel: how they reached Fennec (website, outbound, referral, import or manual).",
      },
      { key: "partnerId", label: "Partner", type: "partner", column: deals.partnerId, report: DIM, gate: partners },
      { key: "lostReason", label: "Lost reason", type: "text", column: deals.lostReason },
      { key: "detailedExplanation", label: "Detailed explanation", type: "textarea", column: deals.detailedExplanation, gate: winBack },
      { key: "objections", label: "Objections raised", type: "textarea", column: deals.objections, gate: winBack },
      { key: "competitor", label: "Competitor", type: "text", column: deals.competitor, gate: winBack },
      { key: "previousProposal", label: "Previous proposal / pricing", type: "textarea", column: deals.previousProposal, gate: winBack },
      { key: "whatWouldChange", label: "What would need to change to reconsider", type: "textarea", column: deals.whatWouldChange, gate: winBack },
      { key: "suggestedWinbackDate", label: "Suggested win-back date", type: "date", column: deals.suggestedWinbackDate, gate: winBack },
      { key: "createdAt", label: "Created", type: "datetime", column: deals.createdAt, report: DATE },
      { key: "stageEnteredAt", label: "Entered its stage", type: "datetime", column: deals.stageEnteredAt, report: DATE },
      { key: "wonAt", label: "Won on", type: "datetime", column: deals.wonAt, report: DATE },
      { key: "lostAt", label: "Lost on", type: "datetime", column: deals.lostAt, report: DATE },
      {
        key: "idleDays",
        label: "Idle days",
        type: "number",
        column: deals.idleDays,
        report: MEASURE,
        note: "Worked out every night from the opportunity's activity.",
      },
      {
        key: "warmthScore",
        label: "Warmth",
        type: "number",
        column: deals.warmthScore,
        report: MEASURE,
        note: "Worked out every night from the opportunity's activity.",
      },
    ],
  },
  task: {
    label: "Tasks",
    table: tasks,
    owner: tasks.ownerId,
    fields: [
      { key: "title", label: "Title", type: "text", column: tasks.title },
      {
        key: "status",
        label: "Status",
        type: "select",
        column: taskStatus,
        closed: ["open", "done", "overdue"],
        report: DIM,
        note: "Worked out from whether it is done and when it is due.",
      },
      { key: "kind", label: "Type", type: "select", column: tasks.kind, closed: TASK_KINDS, report: DIM },
      { key: "slaKind", label: "SLA", type: "select", column: tasks.slaKind, closed: TASK_SLA_KINDS, report: DIM },
      { key: "ownerId", label: "Owner", type: "user", column: tasks.ownerId, report: DIM },
      { key: "dueAt", label: "Due", type: "datetime", column: tasks.dueAt, report: DATE },
      { key: "completedAt", label: "Completed on", type: "datetime", column: tasks.completedAt, report: DATE },
      { key: "createdAt", label: "Created", type: "datetime", column: tasks.createdAt, report: DATE },
    ],
  },
  call: {
    label: "Calls",
    table: calls,
    owner: calls.ownerId,
    fields: [
      { key: "ownerId", label: "Owner", type: "user", column: calls.ownerId, report: DIM },
      { key: "direction", label: "Direction", type: "select", column: calls.direction, closed: callDirection.enumValues, report: DIM },
      // The instance's list, so an outcome an admin adds is reported too (Decision 5).
      { key: "outcome", label: "Outcome", type: "select", column: calls.outcome, list: "call_outcome", report: DIM },
      {
        key: "connected",
        label: "Connected",
        type: "checkbox",
        // The Overview's answered call, a conversation, not CloudTalk's "picked up".
        column: sql.raw(connectedCallSql('"calls"')),
        report: DIM,
        note: "A conversation, as the Overview and Reports count one: a connected outcome a person set, or connected_call_seconds of talk (default 30) when no person chose the outcome or only the phone system's pickup decided it.",
      },
      { key: "campaign", label: "Campaign", type: "text", column: calls.campaign, report: DIM, gate: callsCarry("campaign") },
      { key: "startedAt", label: "Started", type: "datetime", column: calls.startedAt, report: DATE },
      { key: "talkTimeSec", label: "Talk time (seconds)", type: "number", column: calls.talkTimeSec, report: MEASURE, gate: callsCarry("talkTimeSec") },
      ...geoFields("call"),
    ],
  },
  activity: {
    label: "Activities",
    table: activities,
    owner: activities.actorUserId,
    fields: [
      { key: "kind", label: "Kind", type: "select", column: activities.kind, closed: activityKind.enumValues, report: DIM },
      { key: "actorUserId", label: "By", type: "user", column: activities.actorUserId, report: DIM },
      { key: "title", label: "Title", type: "text", column: activities.title },
      { key: "occurredAt", label: "When", type: "datetime", column: activities.occurredAt, report: DATE },
      { key: "durationMinutes", label: "Duration (minutes)", type: "number", column: activities.durationMinutes, report: MEASURE },
      ...geoFields("activity"),
    ],
  },
  meeting: {
    label: "Meetings",
    table: MEETINGS,
    owner: meeting("owner_id"),
    // A stage move is a booking only when none of the lead's meetings was booked in the
    // report's dates: those are its bookings (`meetingBookings`, decided per period).
    periodRule: (inPeriod) => sql`NOT ("meetings".booking_move AND EXISTS (SELECT 1 FROM discovery_meetings pbm
      WHERE pbm.lead_id = "meetings".lead_id AND ${raw(booking("pbm"))} AND ${inPeriod(sql`pbm.booked_at`)}))`,
    fields: [
      {
        key: "meeting",
        label: "Meeting",
        type: "text",
        column: meeting("unit"),
        report: { distinct: true },
        note: "The meeting itself: the people in one calendar event at one time are one meeting. Count it with distinct to count each meeting once.",
      },
      { key: "outcome", label: "Outcome", type: "select", column: meeting("outcome"), closed: MEETING_OUTCOMES, report: DIM },
      {
        key: "bookedAt",
        label: "Booked on",
        type: "datetime",
        column: meeting("booked_at"),
        report: DATE,
        note: "When it was booked. Empty for a reschedule (the meeting it moved was booked) and for a meeting known only from having happened. A lead moved into a meeting stage with no meeting to show is a booking that day.",
      },
      { key: "scheduledAt", label: "Sits on", type: "datetime", column: meeting("scheduled_at"), report: DATE, note: "When it takes place. A lead marked as sat before meetings were kept sat the day it was marked." },
      { key: "ownerId", label: "Owner", type: "user", column: meeting("owner_id"), report: DIM, note: "Its lead's owner." },
      { key: "leadSource", label: "Lead source", type: "select", column: meeting("lead_source"), list: "lead_source", report: DIM, note: "Its lead's lead source." },
      ...geoFields("meeting"),
    ],
  },
  touch: {
    label: "Touches",
    table: TOUCHES,
    owner: touch("by"),
    fields: [
      {
        key: "channel",
        label: "Channel",
        type: "select",
        column: touch("channel"),
        closed: ["calls", "emails", "linkedin"],
        labels: { calls: "Call", emails: "Email", linkedin: "LinkedIn message" },
        report: DIM,
      },
      { key: "ownerId", label: "By", type: "user", column: touch("by"), report: DIM, note: "A call's rep, an email's sender, a LinkedIn message's logger." },
      { key: "at", label: "When", type: "datetime", column: touch("at"), report: DATE },
      {
        key: "person",
        label: "Person",
        type: "text",
        column: touch("contact_id"),
        report: { distinct: true },
        note: "Who was touched. Count it with distinct for the people approached, each once.",
      },
      {
        key: "touch",
        label: "Touch",
        type: "text",
        column: touch("unit"),
        report: { distinct: true },
        note: "The call, the email or the message itself: an email to several people, or synced from several mailboxes, is one. Count it with distinct.",
      },
      ...geoFields("touch"),
    ],
  },
  // Partners and partnership leads (PART-09): listed so their own
  // fields have built-in keys to stand beside, and reportable like the rest.
  partner: {
    label: "Partners",
    table: partnerRows,
    owner: partnerRows.ownerId,
    gate: partners,
    fields: [
      { key: "name", label: "Partner name", type: "text", column: partnerRows.name },
      { key: "kind", label: "Kind", type: "select", column: partnerRows.kind, list: "partner_kind", report: DIM },
      { key: "status", label: "Status", type: "select", column: partnerRows.status, closed: partnerStatus.enumValues, report: DIM },
      { key: "contactId", label: "Person", type: "contact", column: partnerRows.contactId },
      { key: "companyId", label: "Company", type: "company", column: partnerRows.companyId },
      { key: "brandId", label: "Brand", type: "brand", column: partnerRows.brandId, report: DIM },
      { key: "ownerId", label: "Owner", type: "user", column: partnerRows.ownerId, report: DIM },
      { key: "commissionPct", label: "Commission %", type: "number", column: partnerRows.commissionPct },
      // A share or a fixed amount per won deal (PART-12): reports split partners by it.
      { key: "commissionKind", label: "Paid by", type: "select", column: partnerRows.commissionKind, closed: ["share", "fixed"], report: DIM },
      { key: "location", label: "Region", type: "text", column: partnerRows.location, report: DIM },
      { key: "partnershipNature", label: "Nature of the partnership", type: "textarea", column: partnerRows.partnershipNature },
      { key: "agreementSigned", label: "Agreement signed", type: "checkbox", column: partnerRows.agreementSigned, report: DIM },
      { key: "agreementSignedAt", label: "Agreement signed on", type: "date", column: partnerRows.agreementSignedAt, report: DATE },
      { key: "agreementUrl", label: "Agreement link", type: "url", column: partnerRows.agreementUrl },
      { key: "startDate", label: "Start date", type: "date", column: partnerRows.startDate, report: DATE },
      { key: "paymentReference", label: "Payment reference", type: "text", column: partnerRows.paymentReference },
      { key: "paymentNotes", label: "Payment notes", type: "textarea", column: partnerRows.paymentNotes },
      { key: "notes", label: "Notes", type: "textarea", column: partnerRows.notes },
      { key: "createdAt", label: "Created", type: "datetime", column: partnerRows.createdAt, report: DATE },
    ],
  },
  partner_lead: {
    label: "Partnership leads",
    table: partnerLeads,
    owner: partnerLeads.ownerId,
    gate: partners,
    fields: [
      { key: "status", label: "Status", type: "select", column: partnerLeads.status, list: "partner_lead_status", report: DIM },
      { key: "kind", label: "Kind", type: "select", column: partnerLeads.kind, list: "partner_kind", report: DIM },
      { key: "contactId", label: "Person", type: "contact", column: partnerLeads.contactId },
      { key: "companyId", label: "Company", type: "company", column: partnerLeads.companyId },
      { key: "brandId", label: "Brand", type: "brand", column: partnerLeads.brandId, report: DIM },
      { key: "ownerId", label: "Owner", type: "user", column: partnerLeads.ownerId, report: DIM },
      { key: "source", label: "Channel", type: "select", column: partnerLeads.source, closed: contactSource.enumValues, report: DIM },
      { key: "sourceDetail", label: "Source detail", type: "text", column: partnerLeads.sourceDetail },
      { key: "location", label: "Region", type: "text", column: partnerLeads.location, report: DIM },
      { key: "partnershipNature", label: "Nature of the partnership", type: "textarea", column: partnerLeads.partnershipNature },
      { key: "message", label: "Message", type: "textarea", column: partnerLeads.message },
      { key: "createdAt", label: "Created", type: "datetime", column: partnerLeads.createdAt, report: DATE },
    ],
  },
};

/**
 * `hidden_fields`: "lead.vertical, company.location", each a field Customize
 * offers to hide. Blank hides nothing. A module's gate is not asked, so a
 * partner field hidden while Partners was off stays hidden when it returns.
 */
export function parseHiddenFields(raw: unknown, refuse: (message: string) => never): string[] {
  const parts = Array.isArray(raw) ? raw.map((v) => String(v)) : String(raw ?? "").split(",");
  const entries: string[] = [];
  for (const part of parts) {
    const entry = part.trim();
    if (!entry) continue;
    const [object = "", key = ""] = entry.split(".");
    if (!(CUSTOMIZABLE as readonly string[]).includes(object)) {
      refuse(`“${entry}” does not name a record type; use one of: ${CUSTOMIZABLE.join(", ")}.`);
    }
    const field = OBJECTS[object as ObjectKey].fields.find((f) => f.key === key);
    if (!field) refuse(`“${key}” is not a built-in field of ${object}; list_fields names them.`);
    if (!field.hideable) {
      const offered = OBJECTS[object as ObjectKey].fields.filter((f) => f.hideable).map((f) => f.key);
      refuse(`${object}.${key} cannot be hidden: on ${object} these can: ${offered.join(", ")}.`);
    }
    if (!entries.includes(entry)) entries.push(entry);
  }
  return entries;
}

/**
 * `required_fields` (Corwin): "deal.valueCentimes@stg_…, lead.companyId@discovery_booked,
 * contact.email", each a field Customize offers to require, with the stage it
 * applies from on a lead or an opportunity, or none for always. A custom
 * field's key and an opportunity stage's id are only shaped here: `setSetting`
 * asks the tables. One rule a field. Blank requires nothing.
 */
export function parseRequiredFields(raw: unknown, refuse: (message: string) => never): string[] {
  const parts = Array.isArray(raw) ? raw.map((v) => String(v)) : String(raw ?? "").split(",");
  const entries: string[] = [];
  for (const part of parts) {
    const entry = part.trim();
    if (!entry) continue;
    const { object, key, from } = requiredRule(entry);
    if (!(CUSTOMIZABLE as readonly string[]).includes(object)) {
      refuse(`“${entry}” does not name a record type; use one of: ${CUSTOMIZABLE.join(", ")}.`);
    }
    const builtin = OBJECTS[object as ObjectKey].fields.find((f) => f.key === key);
    if (builtin && !builtin.requirable) {
      const offered = OBJECTS[object as ObjectKey].fields.filter((f) => f.requirable).map((f) => f.key);
      refuse(`${object}.${key} cannot be required: on ${object} these can, besides your own fields: ${offered.join(", ")}.`);
    }
    if (!builtin && !/^[a-z0-9][a-z0-9_]{0,59}$/.test(key)) refuse(`“${key}” is not a field of ${object}; list_fields names them.`);
    if (from !== null) {
      if (object === "lead" && !(LEAD_LADDER as readonly string[]).slice(1).includes(from)) {
        refuse(`A lead rule starts at one of: ${LEAD_LADDER.slice(1).join(", ")}; leave the stage off for always.`);
      }
      if (object === "deal" && !/^stg_[A-Za-z0-9_]+$/.test(from)) refuse(`An opportunity rule starts at a stage id (stg_…), from list_pipelines.`);
      if (object === "contact" || object === "company") refuse(`${object} has no stages: “${object}.${key}” is required always or not at all.`);
    }
    if (entries.some((e) => requiredRule(e).object === object && requiredRule(e).key === key)) {
      refuse(`${object}.${key} is named twice; give a field one rule.`);
    }
    entries.push(entry);
  }
  return entries;
}

export function isObjectKey(value: string): value is ObjectKey {
  return (OBJECT_KEYS as readonly string[]).includes(value);
}

/** An object's built-in fields as this instance has them: a switched-off module's are left out. */
/** The record type is on: its module, where it has one, is not switched off. */
export function objectOn(object: ObjectKey): boolean {
  const gate = OBJECTS[object].gate;
  return !gate || gate();
}

export function builtinFields(object: ObjectKey): BuiltinField[] {
  if (!objectOn(object)) return [];
  return OBJECTS[object].fields.filter((field) => !field.gate || field.gate());
}
