import { asc, eq, or, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { businessDateString, businessWallClock } from "@/common/business-days";
import { addDays, addMonths } from "@/common/date-math";
import { formatCentimes } from "@/common/money";
import { businessTimeZone, features } from "@/config/env";
import { reportsDb, type DbOrTx } from "@/db/client";
import {
  activities,
  brands,
  calls,
  companies,
  contacts,
  deals,
  leads,
  partnerLeads,
  partners,
  pipelines,
  pipelineStages,
  tasks,
  users,
} from "@/db/schema";
import {
  builtinFields,
  noteCallColumns,
  objectOn,
  OBJECTS,
  type BuiltinField,
  type FieldType,
  type ObjectDef,
  type ObjectKey,
} from "@/modules/data-model/catalog";
import { COMPANY_SIZE_LABELS, humanizeOption, LEAD_SOURCE_LABELS } from "@/modules/leads/constants";
import { renameLead } from "@/modules/leads/noun";
import { leadSourceKey } from "@/modules/leads/repository";
import { picklistLooks } from "@/modules/settings/picklists";
import { isOptionListName, optionList } from "@/modules/settings/option-lists";
import { activeCustomFields, customReportFields } from "@/modules/custom-fields/service";
import { isCustomEntity } from "@/modules/custom-fields/values";
import { LEAD_STAGES, stageLabel } from "@/modules/leads/stage-labels";
import { defaultPipeline, type Pipeline, type Stage } from "@/modules/pipelines/service";
import { getSettings, type OutreachChannel, type Settings } from "@/modules/settings/registry";
import { normalizePeriodStart } from "@/modules/targets/service";
import { isTestCompany, isTestContact, isTestDeal, isTestLead, isTestPartner, isTestPartnerLead, touchesTestRecord } from "@/modules/test-records/service";
import { ReportError } from "./errors";
import { touchSide } from "./outbound-calls";
import { ownedBy } from "./owners";
import { emailKey, emailSender, linkedinSent, outboundEmail } from "./sent-emails";
import {
  parseReportQuery,
  parseReportRecords,
  reportDay,
  type Bucket,
  type ReportFilter,
  type ReportPoint,
  type ReportQuery,
  type ReportRecords,
  type ReportResult,
  type ReportRow,
  type ReportSplit,
  type ReportValue,
} from "./report-query";
import type { CurrencyTotal } from "./service";
import { stageSql } from "@/modules/leads/stage-sql";
import { weekStartOf } from "@/common/week-start";
import { weekTrunc } from "./week-sql";

/**
 * The report engine: one record type counted, or one of its number fields
 * summed, averaged or ranged, for the whole set, per value of a field, or per
 * period on the business clock.
 *
 * SQL is put together only from the catalogue's constant expressions and the
 * fragments below. A value from the query is always a bound parameter, cast
 * where Postgres would otherwise guess, and the SELECT groups by ordinal, so an
 * expression holding a parameter need not match its GROUP BY word for word.
 *
 * Settings, the pipeline and its stages are read through the caller's
 * connection first; the aggregate and its labels then run on `reportsDb()`,
 * which is read-only and stops any statement after five seconds.
 */

interface ReportContext {
  /** Whose records `owner: "me"` means. */
  userId?: string;
  /** The currency a money group or series is in when the measure names none: a dashboard's filter. */
  currency?: string;
  /** What "this week" is measured from; tests pin it. */
  now?: Date;
}

/** Groups shown before the rest fold into Other. */
const DEFAULT_LIMIT = 10;
/** A second grouping's values shown before the rest fold into one: a stack of more colours reads as noise. */
const SPLIT_LIMIT = 6;
/** A series longer than this is a period or a bucket chosen by mistake. */
const MAX_POINTS = 1000;

/**
 * Opportunity measures worked out when the report runs. Not catalogue fields,
 * because Settings → Customize lists those and these are not columns anyone
 * fills. `daysToClose` is on closed opportunities only and `daysInStage` on
 * open ones; anything else is null, which every aggregate leaves out.
 */
const COMPUTED: Partial<Record<ObjectKey, BuiltinField[]>> = {
  deal: [
    {
      key: "daysToClose",
      label: "Days to close",
      type: "number",
      // History brought in with no day it opened was opened the instant it
      // closed (`importDealsCsv`): its days to close are unknown, not zero.
      column: sql`CASE WHEN ${deals.status} <> 'open' AND coalesce(${deals.wonAt}, ${deals.lostAt}) > ${deals.createdAt}
        THEN extract(epoch FROM coalesce(${deals.wonAt}, ${deals.lostAt}) - ${deals.createdAt}) / 86400 END`,
      report: { measure: true, filter: true },
    },
    {
      key: "daysInStage",
      label: "Days in stage",
      type: "number",
      column: sql`CASE WHEN ${deals.status} = 'open'
        THEN extract(epoch FROM now() - ${deals.stageEnteredAt}) / 86400 END`,
      report: { measure: true, filter: true },
    },
    {
      key: "closedAt",
      label: "Closed on",
      type: "datetime",
      column: sql`coalesce(${deals.wonAt}, ${deals.lostAt})`,
      report: { date: true, filter: true },
      note: "When it was won or lost; empty while open. What a win rate is counted over.",
    },
    {
      key: "leadSource",
      label: "Lead source",
      type: "select",
      column: sql`(SELECT c.lead_source FROM contacts c WHERE c.id = "deals"."contact_id")`,
      list: "lead_source",
      report: { group: true, filter: true },
      note: "Its contact's lead source: where the pipeline and the revenue came from.",
    },
  ],
  // The rates' conditions (Bastian): written against the table names,
  // since a drizzle column loses its qualifier in a single-table query and
  // would bind to the subquery's own row.
  lead: [
    {
      key: "contacted",
      label: "Contacted",
      type: "checkbox",
      column: sql`(EXISTS (SELECT 1 FROM calls rc WHERE rc.contact_id = "leads"."contact_id" AND rc.direction = 'outbound'
          AND rc.started_at >= "leads"."created_at")
        OR EXISTS (SELECT 1 FROM activities ra WHERE ra.contact_id = "leads"."contact_id" AND ra.occurred_at >= "leads"."created_at"
          AND (${outboundEmail("ra")} OR ${linkedinSent("ra")}))
        OR EXISTS (SELECT 1 FROM discovery_meetings rm WHERE rm.lead_id = "leads"."id"))`,
      report: { group: true, filter: true },
      note: "Called, emailed or messaged on LinkedIn since the lead came in, or booked a meeting.",
    },
    {
      key: "meetingBooked",
      label: "Meeting booked",
      type: "checkbox",
      column: sql`(EXISTS (SELECT 1 FROM discovery_meetings rm WHERE rm.lead_id = "leads"."id")
        OR "leads"."discovery_completed_at" IS NOT NULL OR "leads"."status" IN (${stageSql("meeting_booked")}, ${stageSql("meeting_held")}, ${stageSql("converted")}))`,
      report: { group: true, filter: true },
      note: "A meeting was booked with them at some point, or they reached the meeting-booked stage or later.",
    },
    {
      key: "meetingBookedAt",
      label: "First meeting booked on",
      type: "datetime",
      column: sql`(SELECT min(rm.booked_at) FROM discovery_meetings rm WHERE rm.lead_id = "leads"."id")`,
      report: { date: true, filter: true },
    },
    {
      key: "meetingHeld",
      label: "Meeting held",
      type: "checkbox",
      column: sql`("leads"."discovery_completed_at" IS NOT NULL
        OR EXISTS (SELECT 1 FROM discovery_meetings rm WHERE rm.lead_id = "leads"."id" AND rm.outcome = 'sat'))`,
      report: { group: true, filter: true },
      note: "A meeting with them sat, or they reached the meeting-held stage.",
    },
  ],
  // The emails sent, each once however many mailboxes synced it, by who sent
  // it (Anselm: the standup's Emails sent as an engine widget, not a builtin).
  activity: [
    {
      key: "emailSent",
      label: "Email sent",
      type: "checkbox",
      column: outboundEmail('"activities"'),
      report: { group: true, filter: true },
      note: "An email we sent: from Fennec, or synced from a mailbox as sent. Not an auto-reply or a calendar invitation.",
    },
    {
      key: "message",
      label: "Message",
      type: "text",
      column: emailKey('"activities"'),
      report: { distinct: true },
      note: "The email itself: the copies synced from several mailboxes are one message. Count it with distinct.",
    },
    {
      key: "sentBy",
      label: "Sent by",
      type: "user",
      column: emailSender('"activities"'),
      report: { group: true, filter: true },
      note: "Who sent it: for an email synced from a mailbox, the person whose mailbox it left; otherwise whoever logged it.",
    },
  ],
  call: [
    {
      key: "side",
      label: "Side",
      type: "select",
      column: touchSide(sql`"calls"."contact_id"`, sql`"calls"."deal_id"`, sql`"calls"."started_at"`),
      closed: ["outreach", "pipeline", "unattributed"],
      labels: { outreach: "Outreach", pipeline: "Pipeline", unattributed: "No lead yet" },
      report: { group: true, filter: true },
      note: "Where the person stood when called, as the Overview splits calls: outreach, pipeline, or nobody with a lead yet.",
    },
  ],
  touch: [
    {
      key: "side",
      label: "Side",
      type: "select",
      column: touchSide(sql`"touches".contact_id`, sql`"touches".deal_id`, sql`"touches".at`),
      closed: ["outreach", "pipeline", "unattributed"],
      labels: { outreach: "Outreach", pipeline: "Pipeline", unattributed: "No lead yet" },
      report: { group: true, filter: true },
      note: "Where the person stood when touched, as the Overview splits touches: outreach, pipeline, or nobody with a lead yet.",
    },
  ],
};

/**
 * A touch's fields that read which channels count as outreach (`outreach_channels`,
 * passed in, as the Overview's people approached and net-new leads read them).
 */
function touchFields(counted: readonly OutreachChannel[]): BuiltinField[] {
  const on = (channel: OutreachChannel) => (counted.includes(channel) ? sql`TRUE` : sql`FALSE`);
  // The person's first touch since they first became a lead, on a counted channel, none about a
  // test record, in `netNewLeads`' order: its channel and id, or its time.
  const first = (pick: SQL) => sql`(SELECT ${pick} FROM (
      SELECT 'calls'::text AS channel, fc.id, fc.started_at AS at, fc.deal_id FROM calls fc
      WHERE ${on("calls")} AND fc.contact_id = "touches".contact_id AND fc.direction = 'outbound'
      UNION ALL
      SELECT CASE WHEN ${linkedinSent("fa")} THEN 'linkedin' ELSE 'emails' END, fa.id, fa.occurred_at, fa.deal_id FROM activities fa
      WHERE fa.contact_id = "touches".contact_id AND ((${on("emails")} AND ${outboundEmail("fa")}) OR (${on("linkedin")} AND ${linkedinSent("fa")}))
    ) f
    WHERE f.at >= (SELECT min(fl.created_at) FROM leads fl WHERE fl.contact_id = "touches".contact_id AND NOT ${isTestLead(sql`fl.id`)})
      AND NOT ${touchesTestRecord(sql`"touches".contact_id`, sql`f.deal_id`)}
    ORDER BY f.at, f.channel, f.id LIMIT 1)`;
  return [
    {
      key: "outreachChannel",
      label: "On an outreach channel",
      type: "checkbox",
      column: counted.length ? sql`"touches".channel IN (${sql.join(counted.map((c) => sql`${c}`), sql`, `)})` : sql`FALSE`,
      report: { group: true, filter: true },
      note: "On a channel counted as outreach (outreach_channels: calls and emails unless changed), as people approached are counted.",
    },
    {
      key: "firstTouch",
      label: "First outreach",
      type: "checkbox",
      column: sql`COALESCE("touches".contact_id IS NOT NULL AND ("touches".channel, "touches".id) = ${first(sql`f.channel, f.id`)}, FALSE)`,
      report: { group: true, filter: true },
      note: "The person's first touch since they became a lead, on a channel counted as outreach. With Side outreach, a net-new lead processed.",
    },
    {
      key: "firstTouchAt",
      label: "First outreach on",
      type: "datetime",
      column: first(sql`f.at`),
      report: { date: true, filter: true },
      note: "When the person was first touched since they became a lead, on a channel counted as outreach.",
    },
  ];
}

/**
 * What the engine may name on a record type: its fields as this instance has
 * them, then the computed ones. `counted` is outreach_channels, which a
 * touch's outreach fields read; only a query's plan needs it right.
 */
export function reportFields(object: ObjectKey, counted: readonly OutreachChannel[] = []): BuiltinField[] {
  return [...builtinFields(object), ...(COMPUTED[object] ?? []), ...(object === "touch" ? touchFields(counted) : [])];
}

interface Plan {
  query: ReportQuery;
  object: ObjectKey;
  def: ObjectDef;
  settings: Settings;
  zone: string;
  fields: BuiltinField[];
  measure?: BuiltinField;
  group?: BuiltinField;
  /** The second grouping, splitting each group. */
  split?: BuiltinField;
  bucket?: Bucket;
  /** Business days; `to` is the first day after. */
  /** `until`: dateRange.toNow's moment, before which the window also stops. */
  window?: { field: BuiltinField; from: string; to: string; until?: Date };
  filters: SQL[];
  /** One rep, or a few together; unset for anyone. */
  ownerIds?: string[];
  /** The person field they are read from: the query's ownerField, else the record type's owner. */
  ownerColumn?: AnyPgColumn | SQL;
  pipeline?: Pipeline & { stages: Stage[] };
  /** The one currency money is counted in; unset for a metric that answers every currency apart. */
  currency?: string;
  /** A multi-select grouping or split: each one's values as rows (`heldValues`), joined in under `mg` and `ms`. */
  held: { group?: SQL; split?: SQL };
  /** A rate's conditions, all of which a record must hold to count as a match. */
  match?: SQL;
}

const VERB = {
  group: "grouped by",
  filter: "filtered by",
  measure: "summed or averaged",
  distinct: "counted with distinct",
  date: "used as a date",
} as const;

/**
 * Check a query against this instance and resolve everything it names. Every
 * refusal names the path it came from; a field this instance does not have
 * carries its key, so a saved widget can say "Unavailable" rather than zero.
 */
async function planReport(db: DbOrTx, input: unknown, ctx: ReportContext): Promise<Plan> {
  const query = parseReportQuery(input);
  const { object } = query;
  const def = OBJECTS[object];
  const settings = await getSettings(db);
  const noun = renameLead(def.label.toLowerCase(), settings.leadNoun);

  if (!objectOn(object)) throw new ReportError(`object: ${noun} are switched off on this instance.`, object);
  if (object === "call" && !features.cloudtalk()) {
    const [row] = await rowsOf(db, sql`SELECT EXISTS (SELECT 1 FROM ${calls}) AS found`);
    if (!row?.found) throw new ReportError("object: this instance has no calls to report on.", "call");
  }
  // Talk time and a campaign are fields once a call carries them (REP-12).
  if (object === "call") await noteCallColumns(db);

  // An admin's own fields (Corwin) join the built-in ones, by their keys.
  const fields = [
    ...reportFields(object, settings.outreachChannels),
    ...(isCustomEntity(object) ? customReportFields(await activeCustomFields(db, object)) : []),
  ];
  const find = (path: string, key: string, use: keyof typeof VERB): BuiltinField => {
    const field = fields.find((f) => f.key === key);
    if (!field) {
      throw OBJECTS[object].fields.some((f) => f.key === key)
        ? new ReportError(`${path}: “${key}” is switched off on this instance.`, key)
        : new ReportError(`${path}: ${noun} have no field “${key}”; list_fields names the ones they have.`, key);
    }
    // Distinct counts the values of anything a report can group by, or of a key kept for counting (an email's message).
    if (!field.report?.[use] && !(use === "distinct" && field.report?.group)) {
      throw new ReportError(`${path}: ${field.label} (${key}) cannot be ${VERB[use]}; list_fields gives each field's report uses.`);
    }
    return field;
  };

  const measure =
    query.measure.fn === "count" || query.measure.fn === "rate"
      ? undefined
      : find("measure.field", query.measure.field, query.measure.fn === "distinct" ? "distinct" : "measure");
  if (query.measure.fn === "distinct" && measure?.type === "money") {
    throw new ReportError(`measure.field: ${measure.label} is money; sum it, or count its records.`);
  }

  let group: BuiltinField | undefined;
  const bucket = query.groupBy?.bucket;
  if (query.groupBy) {
    const named = fields.find((f) => f.key === query.groupBy!.field);
    if (!bucket && named?.report?.date) {
      throw new ReportError(`groupBy.bucket: send day, week, month, quarter or year to group by ${named.label}.`);
    }
    group = find("groupBy.field", query.groupBy.field, bucket ? "date" : "group");
  }

  // A second grouping (Corwin): each group split by another field's
  // values, which add up to the group, so counts and sums only.
  let split: BuiltinField | undefined;
  if (query.splitBy) {
    if (!group || bucket) throw new ReportError("splitBy: a second grouping splits groups: group by a field (not a date) first.");
    if (query.measure.fn !== "count" && query.measure.fn !== "sum") {
      throw new ReportError("splitBy: a second grouping adds its parts up to the group: count, or sum a field.");
    }
    const named = fields.find((f) => f.key === query.splitBy!.field);
    if (named?.report?.date) throw new ReportError(`splitBy.field: ${named.label} is a date; split by a field.`);
    split = find("splitBy.field", query.splitBy.field, "group");
    if (split.key === group.key) throw new ReportError("splitBy.field: split by a different field from groupBy.");
  }

  const span = periodWindow(query.dateRange, ctx.now ?? new Date(), settings.fiscalYearStartMonth);
  const rangeField = query.dateRange ? find("dateRange.field", query.dateRange.field, "date") : undefined;
  const window = rangeField && span
    ? { field: rangeField, ...span, ...(query.dateRange?.toNow ? { until: ctx.now ?? new Date() } : {}) }
    : undefined;

  let ownerIds: string[] | undefined;
  let ownerColumn: Plan["ownerColumn"] = def.owner;
  if (query.ownerField) {
    const named = find("ownerField", query.ownerField, "filter");
    if (named.type !== "user") throw new ReportError(`ownerField: ${named.label} is not a person; send a user field.`);
    ownerColumn = named.column;
  }
  const owners = [query.owner ?? []].flat().filter((o) => o !== "anyone");
  if (owners.length > 0) {
    if (!ownerColumn) throw new ReportError(`owner: ${noun} have no owner; leave owner out, or send "anyone".`);
    if (owners.includes("me") && !ctx.userId) throw new ReportError(`owner: "me" needs a signed-in person.`);
    ownerIds = [...new Set(owners.map((o) => (o === "me" ? ctx.userId! : o)))];
  }

  // Stages belong to one pipeline, and pipelines copied from each other share
  // stage names, so a stage is only ever read inside one.
  const usesStage =
    group?.key === "stageId" || split?.key === "stageId" || (query.filters ?? []).some((f) => f.field === "stageId");
  let pipeline: Plan["pipeline"];
  if (query.pipeline || (object === "deal" && usesStage)) {
    if (object !== "deal") throw new ReportError("pipeline: only opportunities belong to a pipeline.");
    const chosen = query.pipeline
      ? ((await db
          .select()
          .from(pipelines)
          .where(or(eq(pipelines.slug, query.pipeline), eq(pipelines.id, query.pipeline)))
          .limit(1))[0] ?? null)
      : await defaultPipeline(db);
    if (!chosen) {
      throw new ReportError(
        query.pipeline
          ? `pipeline: no pipeline “${query.pipeline}”; list_pipelines names them.`
          : "pipeline: this instance has no pipeline yet.",
      );
    }
    const stages = await db
      .select()
      .from(pipelineStages)
      .where(eq(pipelineStages.pipelineId, chosen.id))
      .orderBy(asc(pipelineStages.position));
    pipeline = { ...chosen, stages };
  }

  let currency: string | undefined;
  const namedCurrency = "currency" in query.measure ? query.measure.currency : undefined;
  if (namedCurrency && measure?.type !== "money") {
    throw new ReportError(`measure.currency: ${measure?.label} is not money.`);
  }
  if (measure?.type === "money") {
    const named = namedCurrency;
    // Grouped by currency, each row is its own currency: the split (design §3.8).
    // Not the record's currency for an admin's money field, which keeps its own.
    const wanted =
      named ??
      (group && (group.type !== "currency" || measure.currency) ? (ctx.currency?.toUpperCase() ?? settings.defaultCurrency) : undefined);
    if (wanted && !settings.currencies.includes(wanted)) {
      throw new ReportError(
        `${named ? "measure.currency" : "currency"}: ${wanted} is not one of this workspace's currencies (${settings.currencies.join(", ")}).`,
      );
    }
    currency = wanted;
  }

  // A multi-select (Corwin) is grouped through the values it holds: a
  // record holding two counts once under each, and once under None when it
  // holds none. The field becomes the joined value, a select like any other.
  const held: Plan["held"] = {};
  const each = (field: BuiltinField | undefined, alias: "mg" | "ms"): BuiltinField | undefined => {
    if (field?.type !== "multiselect") return field;
    held[alias === "mg" ? "group" : "split"] = heldValues(field.column);
    return { ...field, type: "select", column: sql`${sql.identifier(alias)}.v` };
  };
  group = each(group, "mg");
  split = each(split, "ms");

  const zone = businessTimeZone();
  const filters = (query.filters ?? []).map((filter, i) =>
    filterSql(find(`filters.${i}.field`, filter.field, "filter"), filter, `filters.${i}.value`, { object, pipeline, zone }),
  );
  const match =
    query.measure.fn === "rate"
      ? sql.join(
          query.measure.match.map(
            (filter, i) =>
              sql`(${filterSql(find(`measure.match.${i}.field`, filter.field, "filter"), filter, `measure.match.${i}.value`, { object, pipeline, zone })})`,
          ),
          sql` AND `,
        )
      : undefined;

  return { query, object, def, settings, zone, fields, measure, group, split, bucket, window, filters, ownerIds, ownerColumn, pipeline, currency, held, match };
}

/** A multi-select's values as rows of `v`, one per value a record holds, or one NULL when it holds none. */
function heldValues(column: AnyPgColumn | SQL): SQL {
  return sql`(SELECT DISTINCT e.v FROM jsonb_array_elements_text(CASE
    WHEN jsonb_typeof(${column}) = 'array' AND jsonb_array_length(${column}) > 0 THEN ${column} ELSE '[null]'::jsonb END) AS e(v))`;
}

/** The records a grouped report reads, with a multi-select's values joined in. */
function fromSql(plan: Plan): SQL {
  const join = (values: SQL | undefined, alias: string) =>
    values ? sql` CROSS JOIN LATERAL ${values} AS ${sql.identifier(alias)}` : sql``;
  return sql`${plan.def.table}${join(plan.held.group, "mg")}${join(plan.held.split, "ms")}`;
}

/** Said with every grouped result over a multi-select, since its groups can add up to more than its records. */
const MULTI_NOTE = "Grouped by a multi-select: a record counts once in each value it holds, so the groups can add up to more than the records.";

/**
 * Test records are left out of every number (Bastian's PRD, section 5
 * rule 7), through the shared rule in modules/test-records. A task is left as
 * it is: it is somebody's open work until it is done, as on My Week.
 */
const NOT_TEST: Record<ObjectKey, SQL | undefined> = {
  deal: sql`NOT ${isTestDeal(deals.id)}`,
  lead: sql`NOT ${isTestLead(leads.id)}`,
  contact: sql`NOT ${isTestContact(contacts.id)}`,
  company: sql`NOT ${companies.isTest}`,
  task: undefined,
  call: sql`NOT ${touchesTestRecord(calls.contactId, calls.dealId)}`,
  activity: sql`NOT ${touchesTestRecord(activities.contactId, activities.dealId)}`,
  meeting: sql`NOT ${isTestLead(sql`"meetings".lead_id`)} AND NOT ${isTestCompany(sql`"meetings".company_id`)}`,
  touch: sql`NOT ${touchesTestRecord(sql`"touches".contact_id`, sql`"touches".deal_id`)}`,
  partner: sql`NOT ${isTestPartner(partners.id)}`,
  partner_lead: sql`NOT ${isTestPartnerLead(partnerLeads.id)}`,
};

/**
 * Every row a report reads, as one WHERE: the aggregate and the click-through
 * both come through here, so a rule every number must keep is one line in it.
 */
function reportWhere(plan: Plan, ...more: SQL[]): SQL {
  const parts = [
    plan.def.base,
    NOT_TEST[plan.object],
    plan.ownerIds !== undefined ? ownedBy(plan.ownerColumn!, plan.ownerIds) : undefined,
    plan.pipeline ? sql`${deals.pipelineId} = ${plan.pipeline.id}` : undefined,
    plan.window ? windowSql(plan.window, plan.zone) : undefined,
    plan.def.periodRule?.((column) => (plan.window ? windowSql({ ...plan.window, field: { ...plan.window.field, column } }, plan.zone) : sql`true`)),
    // A series point needs a date; a sum, average or range needs a value.
    plan.bucket ? sql`${plan.group!.column} IS NOT NULL` : undefined,
    plan.measure ? sql`${plan.measure.column} IS NOT NULL` : undefined,
    plan.currency ? sql`${currencyColumn(plan)} = ${plan.currency}` : undefined,
    ...plan.filters,
    ...more,
  ].filter((part): part is SQL => part !== undefined);
  return parts.length > 0 ? sql.join(parts.map((part) => sql`(${part})`), sql` AND `) : sql`true`;
}

/**
 * Refuse a query this instance cannot run, without running it: what a widget
 * is checked with when it is saved. The same checks `runReport` makes first.
 */
export async function checkReport(db: DbOrTx, input: unknown, ctx: ReportContext = {}): Promise<void> {
  await planReport(db, input, ctx);
}

export async function runReport(
  db: DbOrTx,
  input: unknown,
  ctx: ReportContext = {},
  conn: DbOrTx = reportsDb(),
): Promise<ReportResult> {
  const plan = await planReport(db, input, ctx);
  if (plan.bucket) return series(conn, plan);
  if (plan.group) return groups(conn, plan);
  return metric(conn, plan);
}

/**
 * The records behind one number of a report: exactly the rows it counted, so a
 * count's `total` is the number shown. A group's `key` (null for None), the
 * folded `other`, a series' `bucket`, or nothing for the whole set.
 */
export async function listReportRecords(
  db: DbOrTx,
  input: unknown,
  pickInput: unknown,
  ctx: ReportContext = {},
  conn: DbOrTx = reportsDb(),
): Promise<ReportRecords> {
  const plan = await planReport(db, input, ctx);
  const pick = parseReportRecords(pickInput ?? {});
  const more: SQL[] = [];
  if (pick.key !== undefined || pick.other) {
    if (!plan.group || plan.bucket) {
      throw new ReportError(
        `records.${pick.other ? "other" : "key"}: this report has no groups: send a bucket for a point of a series, or nothing for every record it counts.`,
      );
    }
    const key = keyOf(plan.group);
    let narrow: SQL;
    if (pick.other) {
      const kept = (await rankedGroups(conn, plan)).slice(0, rowLimit(plan)).map((g) => g.key);
      narrow = notAmong(key, kept);
    } else {
      narrow = sql`${key} IS NOT DISTINCT FROM ${pick.key}`;
    }
    // A multi-select's records: those holding the value, each listed once.
    more.push(plan.held.group ? sql`EXISTS (SELECT 1 FROM ${plan.held.group} AS ${sql.identifier("mg")} WHERE ${narrow})` : narrow);
  } else if (pick.bucket !== undefined) {
    if (!plan.bucket) throw new ReportError("records.bucket: this report is not a series over time.");
    more.push(sql`${bucketKey(plan.group!, plan.bucket, plan)} = ${pick.bucket}`);
  }
  const where = reportWhere(plan, ...more);
  const { table } = plan.def;
  const record = RECORDS[plan.object];
  // A list widget's order (Corwin): a date or number field, latest or
  // highest first, each row showing its value; a tie, or no field, newest first.
  const order = pick.orderBy === undefined ? undefined : orderField(plan, pick.orderBy);
  const shown = order
    ? sql`, ${
        order.type === "date"
          ? sql`to_char(${order.column}, 'YYYY-MM-DD')`
          : order.type === "datetime"
            ? sql`to_char(${order.column} AT TIME ZONE ${plan.zone}, 'YYYY-MM-DD')`
            : sql`(${order.column})::text`
      } AS v${order.type === "money" ? sql`, ${currencyColumn(plan, order)} AS c` : sql``}`
    : sql``;
  const rows = await rowsOf(
    conn,
    sql`SELECT ${record.id ?? sql`${table}.id`} AS id, ${record.label} AS label, ${record.href} AS href${shown} FROM ${table}
      WHERE ${where} ORDER BY ${order ? sql`${order.column} DESC NULLS LAST, ` : sql``}${record.at} DESC, 1 DESC
      LIMIT ${pick.limit ?? 50} OFFSET ${pick.offset ?? 0}`,
  );
  // A distinct count's total is that count; ponytail: its rows may still list two copies of one value.
  const total = plan.query.measure.fn === "distinct" ? sql`count(DISTINCT ${keyOf(plan.measure!)})` : sql`count(*)`;
  const [count] = await rowsOf(conn, sql`SELECT ${total}::int AS n FROM ${table} WHERE ${where}`);
  const valueText = (r: Record<string, unknown>): string | undefined => {
    if (!order || r.v === null || r.v === undefined) return undefined;
    const v = String(r.v);
    if (order.type === "date" || order.type === "datetime") return bucketLabel(v, "day", plan.settings.fiscalYearStartMonth);
    // Each amount in its own currency: a list orders them, it never adds them up.
    if (order.type === "money") return formatCentimes(v, String(r.c));
    return round2(Number(v)).toLocaleString("en-GB");
  };
  return {
    total: Number(count?.n ?? 0),
    rows: rows.map((r) => {
      const value = valueText(r);
      return {
        id: String(r.id),
        label: String(r.label ?? r.id),
        ...(r.href ? { href: String(r.href) } : {}),
        ...(value !== undefined ? { value } : {}),
      };
    }),
  };
}

/** A field a list may be ordered by: a date or a number of these records. */
function orderField(plan: Plan, key: string): BuiltinField {
  const field = plan.fields.find((f) => f.key === key);
  if (!field) {
    const off = plan.def.fields.some((f) => f.key === key);
    throw new ReportError(
      off ? `records.orderBy: “${key}” is switched off on this instance.` : `records.orderBy: these records have no field “${key}”; list_fields names them.`,
      off ? key : undefined,
    );
  }
  if (!field.report?.date && !field.report?.measure) {
    throw new ReportError(`records.orderBy: ${field.label} (${key}) is not a date or a number; order by one of those.`);
  }
  return field;
}

async function rowsOf(conn: DbOrTx, query: SQL): Promise<Array<Record<string, unknown>>> {
  try {
    return (await conn.execute(query)) as unknown as Array<Record<string, unknown>>;
  } catch (err) {
    // query_canceled: the reports pool's statement_timeout. Drizzle wraps the
    // driver's error ("Failed query: …"), so the code is on its cause.
    if ((err as { cause?: { code?: unknown } }).cause?.code === "57014") {
      throw new ReportError("This report took longer than five seconds and was stopped: narrow its period or its filters.");
    }
    throw err;
  }
}

async function metric(conn: DbOrTx, plan: Plan): Promise<ReportResult> {
  const { table } = plan.def;
  const { value } = measureSql(plan);
  const fn = plan.query.measure.fn;
  if (plan.measure?.type === "money") {
    const rows = await rowsOf(
      conn,
      sql`SELECT ${currencyColumn(plan)} AS c, ${value} AS v FROM ${table} WHERE ${reportWhere(plan)} GROUP BY 1`,
    );
    const money: CurrencyTotal[] = rows
      .map((r) => ({ currency: String(r.c), valueCentimes: String(r.v) }))
      .sort((a, b) => {
        // Largest first, the order every per-currency total in Fennec comes in.
        const diff = BigInt(b.valueCentimes) - BigInt(a.valueCentimes);
        return diff > 0n ? 1 : diff < 0n ? -1 : 0;
      });
    const one = plan.currency ? (money[0]?.valueCentimes ?? (fn === "sum" ? "0" : null)) : null;
    return {
      kind: "metric",
      value: one === null ? null : Number(one) / 100,
      ...(plan.currency ? { currency: plan.currency } : {}),
      money,
    };
  }
  const [row] = await rowsOf(conn, sql`SELECT ${value} AS v FROM ${table} WHERE ${reportWhere(plan)}`);
  const raw = row?.v ?? null;
  // Nothing to add up is 0; nothing to average or range is no answer.
  return { kind: "metric", value: raw === null ? (fn === "sum" ? 0 : null) : round2(Number(raw)) };
}

interface Ranked {
  key: string | null;
  label: string;
  /** The aggregate as Postgres printed it: exact for money. */
  raw: string;
  /** For an average's Other: the sum and how many values it is over. */
  sum?: string;
  count?: number;
}

/** Every group of a report, labelled and in the order it is shown; the first `limit` are the rows. */
async function rankedGroups(conn: DbOrTx, plan: Plan): Promise<Ranked[]> {
  const field = plan.group!;
  const { value, sum, count } = measureSql(plan);
  // One spelling of each picklist value, for a value nobody configured: the
  // import's "Lusha; mobile DNC-flagged" is shown as typed, never re-cased.
  const sample = isPicklist(field) ? sql`, min(btrim(${field.column})) AS t` : sql``;
  const parts = sum ? sql`, ${sum} AS s, ${count} AS n` : sql``;
  const rows = await rowsOf(
    conn,
    sql`SELECT ${keyOf(field)} AS k${sample}, ${value} AS v${parts}
      FROM ${fromSql(plan)} WHERE ${reportWhere(plan)} GROUP BY 1`,
  );
  const labels = await labelsFor(conn, plan, field, rows);
  const ranked = rows.map((r) => {
    const key = r.k === null || r.k === undefined ? null : String(r.k);
    return {
      key,
      label: labels.get(key) ?? String(key),
      raw: String(r.v),
      ...(sum ? { sum: String(r.s), count: Number(r.n) } : {}),
    };
  });
  return sortGroups(ranked, plan, field);
}

/** Rows before Other. Money in no one currency is split by currency, and Other would add two together. */
function rowLimit(plan: Plan): number {
  return plan.measure?.type === "money" && !plan.currency ? Infinity : (plan.query.limit ?? DEFAULT_LIMIT);
}

async function groups(conn: DbOrTx, plan: Plan): Promise<ReportResult> {
  const ranked = await rankedGroups(conn, plan);
  const limit = rowLimit(plan);
  const money = plan.measure?.type === "money";
  const tail = ranked.slice(limit);
  const split = plan.split ? await splitGroups(conn, plan) : undefined;
  const rows: ReportRow[] = ranked.slice(0, limit).map((g) => {
    const href = rowHref(plan, g.key);
    return {
      key: g.key,
      label: g.label,
      ...valueOf(g.raw, money),
      ...(href ? { href } : {}),
      ...(split ? { parts: split.parts([g.key]) } : {}),
    };
  });
  return {
    kind: "groups",
    ...(plan.currency ? { currency: plan.currency } : {}),
    rows,
    ...(tail.length > 0 ? { other: { ...fold(tail, plan), ...(split ? { parts: split.parts(tail.map((g) => g.key)) } : {}) } } : {}),
    ...(split ? { splits: split.splits } : {}),
    ...(plan.held.group || plan.held.split ? { note: MULTI_NOTE } : {}),
  };
}

/**
 * The second grouping: its values, the largest overall first (a stage in
 * stage order) and past `SPLIT_LIMIT` folded into one, and each group's part
 * of each, read in one more query over the same rows. A count or a sum, so
 * the parts add up to their group exactly; money stays in the one currency
 * the groups are in.
 */
async function splitGroups(conn: DbOrTx, plan: Plan): Promise<{ splits: ReportSplit[]; parts: (groups: Array<string | null>) => ReportValue[] }> {
  const field = plan.split!;
  const money = plan.measure?.type === "money";
  const sample = isPicklist(field) ? sql`, min(btrim(${field.column})) AS t` : sql``;
  const rows = await rowsOf(
    conn,
    sql`SELECT ${keyOf(plan.group!)} AS g, ${keyOf(field)} AS k${sample}, ${measureSql(plan).value} AS v
      FROM ${fromSql(plan)} WHERE ${reportWhere(plan)} GROUP BY 1, 2`,
  );
  const labels = await labelsFor(conn, plan, field, rows);
  const text = (v: unknown) => (v === null || v === undefined ? null : String(v));
  const add = (a: string, b: string) => (money ? String(BigInt(a) + BigInt(b)) : String(Number(a) + Number(b)));
  const cell = new Map<string, string>();
  const totals = new Map<string | null, string>();
  const at = (g: string | null, k: string | null) => JSON.stringify([g, k]);
  for (const r of rows) {
    const k = text(r.k);
    cell.set(at(text(r.g), k), String(r.v));
    totals.set(k, add(totals.get(k) ?? "0", String(r.v)));
  }
  // Ordered the way its own groups would be: by size, a stage in stage order.
  const ordered = sortGroups(
    [...totals].map(([key, raw]) => ({ key, label: labels.get(key) ?? String(key), raw })),
    { ...plan, query: { ...plan.query, sort: undefined } },
    field,
  );
  const kept = ordered.length > SPLIT_LIMIT ? ordered.slice(0, SPLIT_LIMIT - 1) : ordered;
  const rest = ordered.slice(kept.length).map((s) => s.key);
  const splits: ReportSplit[] = [
    ...kept.map((s) => ({ key: s.key, label: s.label })),
    ...(rest.length > 0 ? [{ key: null, label: "Other", other: true as const }] : []),
  ];
  const parts = (groups: Array<string | null>) =>
    splits.map((s) => {
      const keys = s.other ? rest : [s.key];
      const raws = groups.flatMap((g) => keys.map((k) => cell.get(at(g, k)))).filter((v): v is string => v !== undefined);
      return valueOf(raws.reduce(add, "0"), money);
    });
  return { splits, parts };
}

async function series(conn: DbOrTx, plan: Plan): Promise<ReportResult> {
  const field = plan.group!;
  const bucket = plan.bucket!;
  const fy = plan.settings.fiscalYearStartMonth;
  const { value } = measureSql(plan);
  const rows = await rowsOf(
    conn,
    sql`SELECT ${bucketKey(field, bucket, plan)} AS k, ${value} AS v
      FROM ${plan.def.table} WHERE ${reportWhere(plan)} GROUP BY 1`,
  );
  const found = new Map(rows.map((r) => [String(r.k), String(r.v)]));
  const keys = [...found.keys()].sort();
  // Over the period asked for when it is this field's, else from the first
  // bucket that has anything to the last: every bucket between, zero or not.
  const ranged = plan.window?.field.key === field.key ? plan.window : undefined;
  const first = ranged ? bucketStart(ranged.from, bucket, fy) : keys[0];
  const last = ranged ? bucketStart(addDays(ranged.to, -1), bucket, fy) : keys[keys.length - 1];
  const money = plan.measure?.type === "money";
  const points: ReportPoint[] = [];
  for (let at = first; at !== undefined && last !== undefined && at <= last; at = nextBucket(at, bucket)) {
    if (points.length === MAX_POINTS) {
      throw new ReportError(`groupBy.bucket: that is more than ${MAX_POINTS} ${bucket}s; pick a shorter period or a longer bucket.`);
    }
    // A rate of nothing is no rate (a week still to come is not 0%): the line joins the buckets that have one.
    if (plan.query.measure.fn === "rate" && !found.has(at)) continue;
    points.push({ bucket: at, label: bucketLabel(at, bucket, fy), ...valueOf(found.get(at) ?? null, money) });
  }
  return { kind: "series", ...(plan.currency ? { currency: plan.currency } : {}), bucket, points };
}

/** Picklists are open lists: "Lusha" and "lusha" are one value, on both sides of every comparison. */
function isPicklist(field: BuiltinField): boolean {
  return Boolean(field.list) && field.type !== "stage";
}

/** A field's value as a group key: text, null when there is none. */
function keyOf(field: BuiltinField): SQL {
  if (isPicklist(field)) return leadSourceKey(field.column);
  if (field.type === "text") return sql`nullif(btrim(${field.column}), '')`;
  return sql`(${field.column})::text`;
}

/** Where `field`'s currency is: an admin's money field keeps its own beside the amount (Corwin), else the record's. */
function currencyColumn(plan: Plan, field: BuiltinField | undefined = plan.measure): AnyPgColumn | SQL {
  return field?.currency ?? plan.fields.find((f) => f.type === "currency")!.column;
}

const AGGREGATE = { sum: sql`sum`, avg: sql`avg`, min: sql`min`, max: sql`max` } as const;

/** The measure as text, exact for money; an average also gives its sum and count, so Other's is exact too. */
function measureSql(plan: Plan): { value: SQL; sum?: SQL; count?: SQL } {
  const m = plan.query.measure;
  if (m.fn === "rate") {
    // A percentage to one decimal; none of nothing. Its matches and its count, so Other's is exact too.
    const hits = sql`count(*) FILTER (WHERE ${plan.match!})`;
    return {
      value: sql`CASE WHEN count(*) = 0 THEN NULL ELSE round(100.0 * ${hits} / count(*), 1) END::text`,
      sum: sql`${hits}::text`,
      count: sql`count(*)::int`,
    };
  }
  if (m.fn === "count" || !plan.measure) return { value: sql`count(*)::text` };
  if (m.fn === "distinct") return { value: sql`count(DISTINCT ${keyOf(plan.measure)})::text` };
  const col = plan.measure.column;
  if (m.fn !== "avg") return { value: sql`${AGGREGATE[m.fn]}(${col})::text` };
  return {
    // Money is whole cents, so its average is rounded to one.
    value: plan.measure.type === "money" ? sql`round(avg(${col}))::text` : sql`avg(${col})::text`,
    sum: sql`sum(${col})::text`,
    count: sql`count(${col})::int`,
  };
}

/**
 * The first day of a date's bucket, on the business clock: the wall time in
 * the business zone (a `date` has none to shift), a week from the team's
 * first day, and for quarters and years shifted by the financial year's first
 * month on both sides.
 */
function bucketKey(field: BuiltinField, bucket: Bucket, plan: Plan): SQL {
  const local = field.type === "date" ? sql`(${field.column})::timestamp` : sql`(${field.column} AT TIME ZONE ${plan.zone})`;
  const shift = plan.settings.fiscalYearStartMonth - 1;
  const start =
    bucket === "week"
      ? weekTrunc(local)
      : (bucket === "quarter" || bucket === "year") && shift > 0
        ? sql`date_trunc(${bucket}, ${local} - make_interval(months => ${shift})) + make_interval(months => ${shift})`
        : sql`date_trunc(${bucket}, ${local})`;
  return sql`to_char(${start}, 'YYYY-MM-DD')`;
}

/** Midnight starting a business day, in the field's own type. */
function dayStart(field: BuiltinField, day: string, zone: string): SQL {
  return field.type === "date"
    ? sql`${day}::date`
    : sql`${businessWallClock(day, "00:00", zone).toISOString()}::timestamptz`;
}

function windowSql(window: NonNullable<Plan["window"]>, zone: string): SQL {
  const col = window.field.column;
  const until = window.until && window.field.type !== "date" ? sql` AND ${col} < ${window.until.toISOString()}::timestamptz` : sql``;
  return sql`${col} >= ${dayStart(window.field, window.from, zone)} AND ${col} < ${dayStart(window.field, window.to, zone)}${until}`;
}

/** A `contains` value as an ILIKE pattern: its own %, _ and \ are text, not wildcards. */
export function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, "\\$&")}%`;
}

function notAmong(key: SQL, kept: Array<string | null>): SQL {
  const named = kept.filter((k): k is string => k !== null);
  const outside = named.length > 0 ? sql`${key} NOT IN ${named}` : sql`true`;
  return kept.includes(null) ? sql`${key} IS NOT NULL AND ${outside}` : sql`${key} IS NULL OR ${outside}`;
}

type Kind = "key" | "checkbox" | "number" | "date";

function kindOf(field: BuiltinField): Kind {
  if (field.type === "number" || field.type === "money") return "number";
  if (field.type === "date" || field.type === "datetime") return "date";
  if (field.type === "checkbox") return "checkbox";
  return "key";
}

const OPS: Record<Kind, readonly ReportFilter["op"][]> = {
  key: ["is", "is_not", "is_any_of", "is_none_of", "is_empty", "is_not_empty", "contains"],
  checkbox: ["is", "is_not"],
  number: ["is", "is_not", "gt", "gte", "lt", "lte", "between", "is_empty", "is_not_empty"],
  date: ["gt", "gte", "lt", "lte", "between", "is_empty", "is_not_empty"],
};

/** The values a closed field can hold, or undefined for an open one. */
function closedValues(field: BuiltinField, object: ObjectKey, pipeline: Plan["pipeline"]): readonly string[] | undefined {
  if (field.type === "stage") return object === "lead" ? LEAD_STAGES : pipeline?.stages.map((s) => s.id);
  return field.closed;
}

/** One filter as SQL, every value checked against the field and bound. */
function filterSql(
  field: BuiltinField,
  filter: ReportFilter,
  path: string,
  at: { object: ObjectKey; pipeline: Plan["pipeline"]; zone: string },
): SQL {
  const kind = kindOf(field);
  const textual = field.type === "text" || isPicklist(field);
  if (!OPS[kind].includes(filter.op) || (filter.op === "contains" && !textual)) {
    throw new ReportError(
      `${path.replace(/value$/, "op")}: ${field.label} takes ${OPS[kind].filter((op) => op !== "contains" || textual).join(", ")}.`,
    );
  }
  const col = field.column;
  if (!("value" in filter)) {
    return sql`${kind === "key" ? keyOf(field) : col} ${filter.op === "is_empty" ? sql`IS NULL` : sql`IS NOT NULL`}`;
  }
  if (filter.op === "contains") return sql`${col} ILIKE ${likePattern(filter.value)}`;
  const values: Array<string | number | boolean> = Array.isArray(filter.value) ? filter.value : [filter.value];

  if (kind === "number") {
    const numbers = values.map((v) => {
      if (typeof v === "number" || (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim()))) return String(v).trim();
      throw new ReportError(`${path}: ${field.label} is a number; send one.`);
    });
    const n = (i: number) => sql`${numbers[i]}::numeric`;
    switch (filter.op) {
      case "is":
        return sql`${col} = ${n(0)}`;
      case "is_not":
        return sql`${col} IS DISTINCT FROM ${n(0)}`;
      case "gt":
        return sql`${col} > ${n(0)}`;
      case "gte":
        return sql`${col} >= ${n(0)}`;
      case "lt":
        return sql`${col} < ${n(0)}`;
      case "lte":
        return sql`${col} <= ${n(0)}`;
      default:
        if (Number(numbers[0]) > Number(numbers[1])) throw new ReportError(`${path}: ${numbers[1]} is below ${numbers[0]}.`);
        return sql`${col} BETWEEN ${n(0)} AND ${n(1)}`;
    }
  }

  if (kind === "date") {
    const days = values.map((v) => {
      if (typeof v === "string" && reportDay.safeParse(v).success) return v;
      throw new ReportError(`${path}: send ${field.label} as a day, YYYY-MM-DD.`);
    });
    // A day is the whole of it on the business clock: after the 3rd starts at
    // midnight on the 4th, and up to the 3rd runs until then.
    const from = (day: string) => dayStart(field, day, at.zone);
    const after = (day: string) => dayStart(field, addDays(day, 1), at.zone);
    switch (filter.op) {
      case "gt":
        return sql`${col} >= ${after(days[0]!)}`;
      case "gte":
        return sql`${col} >= ${from(days[0]!)}`;
      case "lt":
        return sql`${col} < ${from(days[0]!)}`;
      case "lte":
        return sql`${col} < ${after(days[0]!)}`;
      default:
        if (days[0]! > days[1]!) throw new ReportError(`${path}: ${days[1]} is before ${days[0]}.`);
        return sql`${col} >= ${from(days[0]!)} AND ${col} < ${after(days[1]!)}`;
    }
  }

  if (kind === "checkbox") {
    if (typeof values[0] !== "boolean") throw new ReportError(`${path}: ${field.label} is true or false.`);
    return filter.op === "is" ? sql`${col} = ${values[0]}` : sql`${col} IS DISTINCT FROM ${values[0]}`;
  }

  const allowed = closedValues(field, at.object, at.pipeline);
  const texts = values.map((v) => {
    if (typeof v !== "string") throw new ReportError(`${path}: send ${field.label} as text.`);
    if (allowed && !allowed.includes(v)) {
      throw new ReportError(
        field.type === "stage" && at.object === "deal"
          ? `${path}: “${v}” is not a stage of this pipeline; list_pipelines gives each stage's id.`
          : `${path}: “${v}” is not a ${field.label}: send one of ${allowed.join(", ")}.`,
      );
    }
    return isPicklist(field) ? leadSourceKey(v) : field.type === "text" ? sql`${v.trim()}` : sql`${v}`;
  });
  const key = keyOf(field);
  const list = sql.join(texts, sql`, `);
  switch (filter.op) {
    case "is":
      return sql`${key} = ${texts[0]}`;
    case "is_not":
      return sql`${key} IS DISTINCT FROM ${texts[0]}`;
    case "is_any_of":
      return sql`${key} IN (${list})`;
    default:
      return sql`${key} IS NULL OR ${key} NOT IN (${list})`;
  }
}

const NAMED: Partial<Record<FieldType, { table: PgTable; id: AnyPgColumn; name: AnyPgColumn }>> = {
  user: { table: users, id: users.id, name: users.name },
  company: { table: companies, id: companies.id, name: companies.name },
  brand: { table: brands, id: brands.id, name: brands.name },
  partner: { table: partners, id: partners.id, name: partners.name },
  pipeline: { table: pipelines, id: pipelines.id, name: pipelines.name },
};

/** What each group is called, read after the query: names from their rows, words from the settings. */
async function labelsFor(
  conn: DbOrTx,
  plan: Plan,
  field: BuiltinField,
  rows: Array<Record<string, unknown>>,
): Promise<Map<string | null, string>> {
  const labels = new Map<string | null, string>([[null, field.type === "user" ? "Unassigned" : "None"]]);
  const keys = rows.map((r) => r.k).filter((k): k is string => typeof k === "string");
  const named = NAMED[field.type];
  if (named && keys.length > 0) {
    const found = await rowsOf(
      conn,
      sql`SELECT ${named.id} AS id, ${named.name} AS name FROM ${named.table} WHERE ${named.id} IN ${keys}`,
    );
    for (const r of found) labels.set(String(r.id), String(r.name));
  }
  const offered =
    field.list === "lead_source" ? plan.settings.leadSources : field.list === "company_size" ? plan.settings.companySizes : [];
  // What the dropdowns call a shipped option ("linkedin" → LinkedIn), as leadSourceLabel reads it.
  const shipped =
    field.list === "lead_source" ? LEAD_SOURCE_LABELS : field.list === "company_size" ? COMPANY_SIZE_LABELS : undefined;
  // …after the label Settings → Picklists gave it (Corwin): one read per grouped report.
  const own = field.list === "lead_source" || field.list === "company_size" ? (await picklistLooks(conn))[field.list] : undefined;
  // An ordered option list's labels (disqualify reasons; Corwin), archived options included.
  const items = field.list && isOptionListName(field.list) ? new Map((await optionList(conn, field.list)).map((o) => [o.key, o.label])) : undefined;
  for (const r of rows) {
    const key = typeof r.k === "string" ? r.k : null;
    if (key === null || labels.has(key)) continue;
    let label = key;
    if (field.type === "stage") {
      label =
        plan.object === "lead"
          ? stageLabel(plan.settings.leadStageLabels, key)
          : (plan.pipeline?.stages.find((s) => s.id === key)?.name ?? key);
    } else if (field.type === "checkbox") label = key === "true" ? "Yes" : "No";
    else if (field.closed) label = field.labels?.[key] ?? humanizeOption(key);
    else if (isPicklist(field)) {
      label =
        items?.get(key) ??
        (own && Object.hasOwn(own, key) ? own[key]!.label : null) ??
        shipped?.get(key) ??
        (offered.includes(key) ? humanizeOption(key) : String(r.t ?? key));
    }
    labels.set(key, label);
  }
  return labels;
}

function sortGroups(groups: Ranked[], plan: Plan, field: BuiltinField): Ranked[] {
  const order = closedValues(field, plan.object, plan.pipeline);
  const sort = plan.query.sort ?? (field.type === "stage" ? "natural" : "value_desc");
  const rank = (g: Ranked) => {
    const at = g.key === null || !order ? -1 : order.indexOf(g.key);
    return at < 0 ? Number.MAX_SAFE_INTEGER : at;
  };
  const byLabel = (a: Ranked, b: Ranked) =>
    Number(a.key === null) - Number(b.key === null) ||
    a.label.localeCompare(b.label) ||
    // Two users or companies can share a name: the key keeps their order the
    // same on every call, so Other's click-through folds the same groups.
    String(a.key).localeCompare(String(b.key));
  const compare: Record<NonNullable<ReportQuery["sort"]>, (a: Ranked, b: Ranked) => number> = {
    value_desc: (a, b) => Number(b.raw) - Number(a.raw) || byLabel(a, b),
    value_asc: (a, b) => Number(a.raw) - Number(b.raw) || byLabel(a, b),
    label_asc: byLabel,
    natural: (a, b) => Number(a.key === null) - Number(b.key === null) || rank(a) - rank(b) || byLabel(a, b),
  };
  return [...groups].sort(compare[sort]);
}

/** The folded tail as one figure: added up, or for an average the tail's own average. */
function fold(tail: Ranked[], plan: Plan): ReportValue {
  const fn = plan.query.measure.fn;
  const money = plan.measure?.type === "money";
  if (fn === "rate") {
    const hits = tail.reduce((acc, g) => acc + Number(g.sum), 0);
    const count = tail.reduce((acc, g) => acc + (g.count ?? 0), 0);
    return { value: count > 0 ? Math.round((1000 * hits) / count) / 10 : 0 };
  }
  if (fn === "avg") {
    const total = tail.reduce((acc, g) => acc + Number(g.sum), 0);
    const count = tail.reduce((acc, g) => acc + (g.count ?? 0), 0);
    const average = count > 0 ? total / count : 0;
    return money ? valueOf(String(Math.round(average)), true) : { value: round2(average) };
  }
  if (money) {
    const amounts = tail.map((g) => BigInt(g.raw));
    const pick = (a: bigint, b: bigint) => (fn === "min" ? (b < a ? b : a) : fn === "max" ? (b > a ? b : a) : a + b);
    return valueOf(String(amounts.reduce(pick)), true);
  }
  const values = tail.map((g) => Number(g.raw));
  const total = fn === "min" ? Math.min(...values) : fn === "max" ? Math.max(...values) : values.reduce((a, b) => a + b, 0);
  return { value: round2(total) };
}

function valueOf(raw: string | null, money: boolean): ReportValue {
  if (money) return { value: Number(raw ?? "0") / 100, valueCentimes: raw ?? "0" };
  return { value: raw === null ? 0 : round2(Number(raw)) };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** The lists a group can open, and the parameter each understands for a field. */
const LISTS: Partial<Record<ObjectKey, { path: string; params: Record<string, string> }>> = {
  lead: { path: "/leads", params: { status: "status", leadSource: "leadSource", ownerId: "owner" } },
  deal: { path: "/deals", params: { stageId: "stage", status: "status", ownerId: "owner" } },
  task: { path: "/tasks", params: { status: "status", ownerId: "owner" } },
};

/**
 * The list page showing exactly a group's records, or nothing. Only a count
 * with no period and only `is` filters a list has a parameter for: a list
 * cannot narrow by date, currency or a value's presence, so a link anywhere
 * else would open a different set under the same number.
 */
function rowHref(plan: Plan, key: string | null): string | undefined {
  const list = LISTS[plan.object];
  if (!list || plan.window || plan.query.measure.fn !== "count") return undefined;
  const values = new Map<string, string | null>([[plan.group!.key, key]]);
  const set = (field: string, value: string | null) => {
    if (values.has(field) && values.get(field) !== value) return false;
    values.set(field, value);
    return true;
  };
  // A list filters by one owner at most, and by the record type's own.
  if (plan.query.ownerField && plan.ownerIds !== undefined) return undefined;
  if (plan.ownerIds !== undefined && (plan.ownerIds.length > 1 || !set("ownerId", plan.ownerIds[0]!))) return undefined;
  for (const f of plan.query.filters ?? []) {
    if (f.op !== "is" || typeof f.value !== "string" || !set(f.field, f.value)) return undefined;
  }
  const params: Record<string, string> = {};
  for (const [field, value] of values) {
    const param = list.params[field];
    if (!param) return undefined;
    // The leads list reads "-" as "no lead source"; no list has a word for "no owner".
    if (value === null && field !== "leadSource") return undefined;
    params[param] = value ?? "-";
  }
  const query = (p: Record<string, string>) => new URLSearchParams(p).toString();
  // An absent status opens New there, so "every stage" has to be said.
  if (plan.object === "lead") return `${list.path}?${query({ status: "", ...params })}`;
  // Its open bucket holds the overdue too.
  if (plan.object === "task") {
    return params.status === "overdue" || params.status === "done" ? `${list.path}?${query(params)}` : undefined;
  }
  // The board shows one pipeline, and without a status only 30 days of closures.
  if (!plan.pipeline) return undefined;
  const stage = params.stage === undefined ? undefined : plan.pipeline.stages.find((s) => s.id === params.stage);
  if (params.stage !== undefined && !stage) return undefined;
  const status = params.status ?? (stage ? (stage.isWon ? "won" : stage.isLost ? "lost" : "open") : undefined);
  if (!status) return undefined;
  return `${list.path}?${query({ pipeline: plan.pipeline.slug, ...params, ...(stage ? { stage: stage.slug } : {}), status })}`;
}

/** How each record type names a row of a click-through, links to its page, and orders them. */
/** `id` where the record type is a subquery, whose rows are named by it rather than by a table. */
const RECORDS: Record<ObjectKey, { label: SQL; href: SQL; at: AnyPgColumn | SQL; id?: SQL }> = {
  deal: { label: sql`${deals.title}`, href: sql`'/deals/' || ${deals.id}`, at: deals.createdAt },
  lead: {
    label: sql`(SELECT btrim(c.first_name || ' ' || c.last_name) FROM ${contacts} c WHERE c.id = ${leads}.contact_id)`,
    href: sql`'/leads/' || ${leads.id}`,
    at: leads.createdAt,
  },
  contact: {
    label: sql`btrim(${contacts.firstName} || ' ' || ${contacts.lastName})`,
    href: sql`'/contacts/' || ${contacts.id}`,
    at: contacts.createdAt,
  },
  company: { label: sql`${companies.name}`, href: sql`'/companies/' || ${companies.id}`, at: companies.createdAt },
  task: {
    label: sql`${tasks.title}`,
    href: sql`CASE WHEN ${tasks.dealId} IS NOT NULL THEN '/deals/' || ${tasks.dealId}
      WHEN ${tasks.contactId} IS NOT NULL THEN '/contacts/' || ${tasks.contactId} END`,
    at: tasks.createdAt,
  },
  call: {
    label: sql`coalesce(
      (SELECT nullif(btrim(c.first_name || ' ' || c.last_name), '') FROM ${contacts} c WHERE c.id = ${calls}.contact_id),
      ${calls.externalNumber})`,
    href: sql`CASE WHEN ${calls.contactId} IS NOT NULL THEN '/contacts/' || ${calls.contactId}
      WHEN ${calls.dealId} IS NOT NULL THEN '/deals/' || ${calls.dealId} END`,
    at: calls.startedAt,
  },
  activity: {
    label: sql`${activities.title}`,
    href: sql`CASE WHEN ${activities.dealId} IS NOT NULL THEN '/deals/' || ${activities.dealId}
      WHEN ${activities.contactId} IS NOT NULL THEN '/contacts/' || ${activities.contactId} END`,
    at: activities.occurredAt,
  },
  meeting: {
    id: sql`"meetings".id`,
    label: sql`coalesce((SELECT nullif(btrim(c.first_name || ' ' || c.last_name), '') FROM ${contacts} c WHERE c.id = "meetings".contact_id), 'Meeting')`,
    href: sql`CASE WHEN "meetings".lead_id IS NOT NULL THEN '/leads/' || "meetings".lead_id END`,
    at: sql`coalesce("meetings".scheduled_at, "meetings".booked_at)`,
  },
  touch: {
    id: sql`"touches".id`,
    label: sql`coalesce((SELECT nullif(btrim(c.first_name || ' ' || c.last_name), '') FROM ${contacts} c WHERE c.id = "touches".contact_id), "touches".number, 'Nobody matched')`,
    href: sql`CASE WHEN "touches".contact_id IS NOT NULL THEN '/contacts/' || "touches".contact_id
      WHEN "touches".deal_id IS NOT NULL THEN '/deals/' || "touches".deal_id END`,
    at: sql`"touches".at`,
  },
  partner: { label: sql`${partners.name}`, href: sql`'/partners/' || ${partners.id}`, at: partners.createdAt },
  partner_lead: {
    label: sql`(SELECT btrim(c.first_name || ' ' || c.last_name) FROM ${contacts} c WHERE c.id = ${partnerLeads}.contact_id)`,
    href: sql`'/partner-leads/' || ${partnerLeads.id}`,
    at: partnerLeads.createdAt,
  },
};

/** The team's week start (`business_week_start`), whatever days the business works. */
const weekStart = (day: string): string => weekStartOf(day);

/** The first day of the bucket a business day falls in, as Postgres's date_trunc puts it. */
export function bucketStart(day: string, bucket: Bucket, fiscalYearStartMonth: number): string {
  if (bucket === "day") return day;
  if (bucket === "week") return weekStart(day);
  return normalizePeriodStart(bucket, day, fiscalYearStartMonth);
}

function nextBucket(start: string, bucket: Bucket): string {
  if (bucket === "day") return addDays(start, 1);
  if (bucket === "week") return addDays(start, 7);
  return addMonths(start, bucket === "month" ? 1 : bucket === "quarter" ? 3 : 12);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "5 Oct 2026", "Week of 28 Sep 2026", "Oct 2026", "Oct–Dec 2026", "2026" or "Apr 2026–Mar 2027". */
export function bucketLabel(start: string, bucket: Bucket, fiscalYearStartMonth: number): string {
  const [y, m, d] = start.split("-").map(Number) as [number, number, number];
  const month = (at: string) => {
    const [yy, mm] = at.split("-").map(Number) as [number, number];
    return { name: MONTHS[mm - 1]!, year: yy };
  };
  const spanTo = (months: number) => {
    const end = month(addMonths(start, months - 1));
    const from = month(start);
    return from.year === end.year ? `${from.name}–${end.name} ${end.year}` : `${from.name} ${from.year}–${end.name} ${end.year}`;
  };
  switch (bucket) {
    case "day":
      return `${d} ${MONTHS[m - 1]} ${y}`;
    case "week":
      return `Week of ${d} ${MONTHS[m - 1]} ${y}`;
    case "month":
      return `${MONTHS[m - 1]} ${y}`;
    case "quarter":
      return spanTo(3);
    default:
      return fiscalYearStartMonth === 1 ? String(y) : spanTo(12);
  }
}

/**
 * A query's period as business days, `to` being the first day after it; null
 * for all time. Every bound is a midnight on the business clock: this week is
 * the team's (from `business_week_start`), this quarter and this year follow the financial year, and the last
 * N days run from midnight N days before today through today, the window the
 * decided-leads report already opens (`leadDecisions`).
 */
export function periodWindow(
  range: ReportQuery["dateRange"],
  now: Date,
  fiscalYearStartMonth: number,
): { from: string; to: string } | null {
  if (!range) return null;
  if (range.from && range.to) return { from: range.from, to: addDays(range.to, 1) };
  const today = businessDateString(now);
  const preset = range.preset ?? "all_time";
  const lastDays = /^last_(\d+)_days$/.exec(preset);
  if (lastDays) return { from: addDays(today, -Number(lastDays[1])), to: addDays(today, 1) };
  switch (preset) {
    case "all_time":
      return null;
    case "today":
      return { from: today, to: addDays(today, 1) };
    case "this_week":
      return { from: weekStart(today), to: addDays(weekStart(today), 7) };
    case "last_week":
      return { from: addDays(weekStart(today), -7), to: weekStart(today) };
  }
  const period = preset.endsWith("month") ? "month" : preset.endsWith("quarter") ? "quarter" : "year";
  const months = period === "month" ? 1 : period === "quarter" ? 3 : 12;
  const start = normalizePeriodStart(period, today, fiscalYearStartMonth);
  return preset.startsWith("this_")
    ? { from: start, to: addMonths(start, months) }
    : { from: addMonths(start, -months), to: start };
}
