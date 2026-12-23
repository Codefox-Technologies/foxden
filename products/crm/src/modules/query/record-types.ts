import { and, isNull, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { FieldKind, FieldValue, QueryLink } from "@codefox/shared/query/contract.ts";
import type { QueryField, RecordType } from "@codefox/shared/query/record-type.ts";
import { db } from "@/db/client";
import { activities, calls, companies, contacts, deals, leads, pipelines, pipelineStages, tasks } from "@/db/schema";
import { activeCustomFields } from "@/modules/custom-fields/service";
import { isCustomEntity, type CustomField } from "@/modules/custom-fields/values";
import { KEPT_MEETINGS, noteCallColumns, OBJECTS, type BuiltinField, type FieldType, type ObjectKey } from "@/modules/data-model/catalog";
import { COMPANY_SIZE_LABELS, LEAD_SOURCE_LABELS } from "@/modules/leads/constants";
import { leadSourceKey } from "@/modules/leads/repository";
import { NAMED, NOT_TEST, reportFields } from "@/modules/reporting/aggregate";
import { isOptionListName, leadStages, optionList } from "@/modules/settings/option-lists";
import { getSettings } from "@/modules/settings/registry";

/**
 * Every member sees every record, as on the lists (`suite-read/may-see.ts` says why), so `visible` is the
 * same for all. A field here must be one a member already reads in a list or a get tool, or counts with
 * run_report. What has an access rule of its own is not a record type here: documents (some confidential),
 * prospects, dashboards, partners. Test records are left out of every type.
 */
export interface QueryCaller {
  userId: string;
}

type QueryObject = "lead" | "contact" | "company" | "deal" | "task" | "call" | "activity" | "meeting";

const KIND: Partial<Record<FieldType, FieldKind>> = { number: "number", money: "money", checkbox: "boolean", date: "date", datetime: "datetime" };
const snake = (key: string) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const personName = (id: AnyPgColumn | SQL) =>
  sql`(SELECT coalesce(nullif(btrim(${contacts.firstName} || ' ' || ${contacts.lastName}), ''), ${contacts.email}) FROM ${contacts} WHERE ${contacts.id} = ${id})`;
const text = (name: string, column: AnyPgColumn | SQL, more: Partial<QueryField> = {}): QueryField => ({ name, kind: "text", sql: sql`${column}`, ...more });

/** Null where the id has no name to show. */
function nameOf(field: BuiltinField): SQL | null {
  if (field.type === "contact") return personName(field.column);
  // A lead's stage is a word of its own (`status`); an opportunity's is a row.
  if (field.type === "stage") return field.list ? null : sql`(SELECT ${pipelineStages.name} FROM ${pipelineStages} WHERE ${pipelineStages.id} = ${field.column})`;
  const named = NAMED[field.type];
  return named ? sql`(SELECT ${named.name} FROM ${named.table} WHERE ${named.id} = ${field.column})` : null;
}

async function offeredValues(fields: readonly BuiltinField[]): Promise<Map<string, FieldValue[]>> {
  const settings = await getSettings(db);
  const labelled = (keys: readonly string[], labels: ReadonlyMap<string, string>) => keys.map((value) => ({ value, label: labels.get(value) }));
  const out = new Map<string, FieldValue[]>();
  for (const list of new Set(fields.flatMap((f) => f.list ?? []))) {
    if (list === "lead.status") out.set(list, (await leadStages(db)).map((s) => ({ value: s.key, label: s.label })));
    else if (list === "lead_source") out.set(list, labelled(settings.leadSources, LEAD_SOURCE_LABELS));
    else if (list === "company_size") out.set(list, labelled(settings.companySizes, COMPANY_SIZE_LABELS));
    else if (isOptionListName(list)) out.set(list, (await optionList(db, list)).filter((o) => o.active).map((o) => ({ value: o.key, label: o.label })));
  }
  return out;
}

/** A catalogue note in fewer words, or none, where a query needs less than a person choosing a report does. */
const NOTES: Readonly<Record<string, string | null>> = {
  source: "How it reached Fennec, set by the system. Where it came from is lead_source.",
  country: "ISO code, or unknown: from its location, its company's, or a phone number.",
  worldRegion: null,
  timeZone: null,
  contactId: null,
  stageId: null,
  scheduledAt: null,
  bookedAt: "When it was agreed. Empty for a reschedule: the meeting it moved was the booking.",
  meeting: "The meeting itself: count(distinct meeting) counts one once, however many people sat in it.",
  message: "The email itself: count(distinct message) counts one once, however many mailboxes hold a copy.",
  connected: "A conversation, as every report counts one, not just a pickup.",
  idleDays: "Worked out every night.",
  warmthScore: "0 to 100, worked out every night.",
  "task.status": "open is not due yet: a task past its time is overdue, not open. Every task still to do is completed_at is null.",
};

function fromCatalogue(object: QueryObject, field: BuiltinField, offered: Map<string, FieldValue[]>): QueryField[] {
  const name = snake(field.key);
  const kind = KIND[field.type] ?? "text";
  const values = field.list ? offered.get(field.list) : field.closed?.map((value) => ({ value, label: field.labels?.[value] }));
  const note = [`${object}.${field.key}`, field.key].map((k) => NOTES[k]).find((n) => n !== undefined) ?? (Object.hasOwn(NOTES, field.key) ? null : field.note);
  const own: QueryField = {
    name,
    kind,
    // A picklist by its key however it was typed, as the report engine groups it.
    sql: kind !== "text" ? sql`${field.column}` : field.list && field.type !== "stage" ? leadSourceKey(field.column) : field.closed ? sql`(${field.column})::text` : sql`${field.column}`,
    label: field.label,
    ...(note ? { note } : {}),
    ...(values?.length ? { values } : {}),
    // A record keeps a value that has left its list; a stage and a fixed code are never anything else.
    ...(field.list && field.type !== "stage" ? { open: true as const } : {}),
    ...(kind === "money" ? { currency: "currency" } : {}),
  };
  const shown = nameOf(field);
  return shown ? [own, text(name.endsWith("_id") ? `${name.slice(0, -3)}_name` : `${name}_name`, shown)] : [own];
}

/** The value was checked when it was saved; one that was not is read as empty, never as an error. */
function ownField(field: CustomField, column: AnyPgColumn): QueryField[] {
  const name = `custom.${field.key}`;
  const stored = sql`(${column} ->> ${field.key}::text)`;
  const cast = (value: SQL, type: "numeric" | "date" | "boolean") => sql`(CASE WHEN pg_input_is_valid(${value}, ${sql.raw(`'${type}'`)}) THEN ${value}::${sql.raw(type)} END)`;
  const note = fold(field.label) === fold(field.key) ? {} : { label: field.label, note: field.label };
  const values = field.options.length ? { values: field.options.filter((o) => !o.archived).map(({ value, label }) => ({ value, label })), open: true as const } : {};
  switch (field.type) {
    case "number":
      return [{ name, kind: "number", sql: cast(stored, "numeric"), ...note }];
    case "date":
      return [{ name, kind: "date", sql: cast(stored, "date"), ...note }];
    case "checkbox":
      return [{ name, kind: "boolean", sql: cast(stored, "boolean"), ...note }];
    case "money": {
      const part = (key: string) => sql`(${column} -> ${field.key}::text ->> ${sql.raw(`'${key}'`)})`;
      return [{ name, kind: "money", sql: cast(part("amountCentimes"), "numeric"), currency: `${name}_currency`, ...note }, text(`${name}_currency`, part("currency"))];
    }
    case "multiselect": {
      const array = sql`(${column} -> ${field.key}::text)`;
      const joined = sql`(SELECT string_agg(e.v, ', ') FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(${array}) = 'array' THEN ${array} ELSE '[]'::jsonb END) AS e(v))`;
      return [text(name, joined, { ...values, note: `${field.label}: every value it holds, joined by ", ". Filter with like '%value%'.` })];
    }
    default:
      return [text(name, stored, { ...note, ...values })];
  }
}
const fold = (words: string) => words.toLowerCase().replace(/[^a-z0-9]/g, "");
const OWN_COLUMN: Partial<Record<QueryObject, AnyPgColumn>> = { lead: leads.customFields, contact: contacts.customFields, company: companies.customFields, deal: deals.customFields };

const MORE: Record<QueryObject, QueryField[]> = {
  lead: [text("deal_id", leads.qualifiedDealId, { note: "The opportunity it became." })],
  contact: [],
  company: [],
  deal: [],
  task: [text("body", tasks.body), text("contact_id", tasks.contactId), text("contact_name", personName(tasks.contactId)), text("deal_id", tasks.dealId)],
  call: [
    text("contact_id", calls.contactId, { note: "Empty when the number matched nobody." }),
    text("contact_name", personName(calls.contactId)),
    text("deal_id", calls.dealId),
    text("number", calls.externalNumber),
    text("summary", calls.aiSummary, { authored: true }),
    text("notes", calls.aiNotes, { authored: true }),
  ],
  activity: [
    text("contact_id", activities.contactId),
    text("contact_name", personName(activities.contactId)),
    text("deal_id", activities.dealId),
    text("body", activities.body, { authored: true }),
  ],
  meeting: [
    text("lead_id", sql`"meetings".lead_id`),
    text("contact_id", sql`"meetings".contact_id`),
    text("contact_name", personName(sql`"meetings".contact_id`)),
    text("company_id", sql`"meetings".company_id`),
    text("company_name", sql`(SELECT ${companies.name} FROM ${companies} WHERE ${companies.id} = "meetings".company_id)`),
  ],
};
/** Words somebody outside may have written, of the catalogue's own fields. */
const AUTHORED: ReadonlySet<string> = new Set(["lead.message", "activity.title"]);

async function fieldsOf(object: QueryObject): Promise<QueryField[]> {
  if (object === "call") await noteCallColumns(db);
  const builtin = reportFields(object);
  const offered = await offeredValues(builtin);
  const own = isCustomEntity(object) ? await activeCustomFields(db, object) : [];
  const stages = object === "deal" ? await stageNames() : null;
  return [
    text("id", object === "meeting" ? sql`"meetings".id` : sql`${OBJECTS[object].table}.id`),
    ...MORE[object],
    ...builtin.flatMap((f) => fromCatalogue(object, f, offered)),
    ...own.flatMap((f) => ownField(f, OWN_COLUMN[object]!)),
  ].map((f) => ({
    ...f,
    ...(AUTHORED.has(`${object}.${f.name}`) ? { authored: true as const } : {}),
    ...(stages && f.name === "stage_name" ? { values: stages, open: true as const } : {}),
  }));
}

async function stageNames(): Promise<FieldValue[]> {
  const rows = await db
    .select({ name: pipelineStages.name })
    .from(pipelineStages)
    .innerJoin(pipelines, sql`${pipelines.id} = ${pipelineStages.pipelineId}`)
    .where(and(isNull(pipelineStages.archivedAt), isNull(pipelines.archivedAt)))
    .orderBy(pipelines.position, pipelineStages.position);
  return [...new Set(rows.map((r) => r.name))].map((value) => ({ value }));
}

const link = (field: string, to: QueryObject): QueryLink => ({ field, to });
const everyMember = () => sql`TRUE`;

function recordType(object: QueryObject, about: Pick<RecordType<QueryCaller>, "rowIs" | "tools" | "links" | "example"> & { leavesOut?: string; from?: SQL; base?: SQL }): RecordType<QueryCaller> {
  const rules = [OBJECTS[object].base, NOT_TEST[object], about.base].filter((r): r is SQL => r !== undefined);
  return {
    name: object,
    from: sql`${OBJECTS[object].table}`,
    visible: everyMember,
    fields: () => fieldsOf(object),
    ...about,
    ...(rules.length ? { base: and(...rules)! } : {}),
  };
}

export const RECORD_TYPES: readonly RecordType<QueryCaller>[] = [
  recordType("lead", {
    tools: ["list_leads", "get_lead"],
    rowIs: "One lead: a person coming in, before an opportunity",
    leavesOut: "test records",
    links: [link("contact_id", "contact"), link("company_id", "company"), link("deal_id", "deal")],
    example: "select lead_source, week(created_at) as week, count(*) as leads from fennec.lead where created_at >= week_start(-4) group by 1, 2 order by 2, 3 desc",
  }),
  recordType("contact", {
    tools: ["list_contacts", "get_contact"],
    rowIs: "One person, a lead's or an opportunity's",
    leavesOut: "archived people, test records",
    links: [link("company_id", "company")],
    example: "select first_name, last_name, job_title, email from fennec.contact where company_name ilike '%acme%'",
  }),
  recordType("company", {
    tools: ["list_companies", "get_company"],
    rowIs: "One company",
    leavesOut: "test records",
    links: [link("primary_contact_id", "contact"), link("decision_maker_id", "contact")],
    example: "select c.id, c.name from fennec.company c where not exists (select 1 from fennec.deal d where d.company_id = c.id and d.status = 'open') limit 20",
  }),
  recordType("deal", {
    tools: ["list_deals", "get_deal"],
    rowIs: "One opportunity",
    leavesOut: "test records",
    links: [link("contact_id", "contact"), link("company_id", "company")],
    example: "select owner_name, currency, count(*) as won, sum(value_centimes) as value_centimes from fennec.deal where won_at >= month_start() group by 1, 2 order by 4 desc",
  }),
  recordType("task", {
    tools: ["list_tasks", "get_task"],
    rowIs: "One follow-up task",
    leavesOut: "dismissed tasks",
    // The same condition as `listTasks`.
    base: isNull(tasks.dismissedAt),
    links: [link("contact_id", "contact"), link("deal_id", "deal")],
    example: "select title, due_at, owner_name from fennec.task where status = 'overdue' and owner_id = me() order by due_at",
  }),
  recordType("call", {
    tools: ["list_recent_calls", "get_call"],
    rowIs: "One phone call; get_call has its transcript",
    leavesOut: "test records",
    links: [link("contact_id", "contact"), link("deal_id", "deal")],
    example: "select day(started_at) as day, count(*) as calls, count(*) filter (where connected) as connected from fennec.call where started_at >= days_ago(7) group by 1 order by 1",
  }),
  recordType("activity", {
    tools: ["timeline", "get_activity"],
    rowIs: "One line of a timeline: a note, an email, a call, a meeting, a system event",
    leavesOut: "test records",
    links: [link("contact_id", "contact"), link("deal_id", "deal")],
    example: "select a.occurred_at, a.kind, a.title from fennec.activity a join fennec.deal d on a.deal_id = d.id where d.title ilike '%acme%' order by a.occurred_at desc limit 20",
  }),
  recordType("meeting", {
    tools: ["list_discovery_meetings"],
    rowIs: "One person in one discovery meeting, as the lead's Meetings box keeps it",
    leavesOut: "test records, and older leads marked as met with no meeting kept, which meeting_stats counts",
    from: KEPT_MEETINGS,
    links: [link("lead_id", "lead"), link("contact_id", "contact"), link("company_id", "company")],
    example: "select week(scheduled_at) as week, outcome, count(distinct meeting) as meetings from fennec.meeting where scheduled_at >= week_start(-4) group by 1, 2 order by 1",
  }),
];
