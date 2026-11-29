import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod/v3";
import type { DbOrTx } from "@/db/client";
import {
  appSettings,
  brands,
  companies,
  contacts,
  customFieldDefs,
  dashboards,
  deals,
  leads,
  notificationRules,
  optionListItems,
  partners,
  picklistOptions,
  pipelineStages,
  pipelines,
  salesTargets,
  savedViews,
  users,
} from "@/db/schema";
import { newId } from "@/common/ids";
import { writeAudit } from "@/modules/activities/service";
import { isOptionListName, optionList } from "@/modules/settings/option-lists";
import { isViewList, viewQuery } from "@/modules/saved-views/query";
import { VIEW_ENTITY } from "@/modules/saved-views/service";
import { activeCustomFields } from "@/modules/custom-fields/service";
import { checkCustomFilters } from "@/modules/custom-fields/lists";
import {
  CustomFieldError,
  isCustomEntity,
  isCustomFieldType,
  RECORD_NOUN,
  type CustomEntity,
  type CustomField,
  type CustomFieldType,
  type LinkTarget,
} from "@/modules/custom-fields/values";
import { stageLockReason, type LeadStageRole } from "@/modules/leads/stage-roles";
import { ENVIRONMENT_SETTING_KEYS, SETTING_KEYS, SettingsError, storedSettingRefusal } from "@/modules/settings/registry";

/**
 * A setup: an instance's configuration as one file (the configuration plan of
 * Day 5, PLAT-09). Settings, Workspace downloads it ("Download this
 * setup") and applies one ("Apply a setup"); `export_configuration` and
 * `apply_configuration` do the same over MCP.
 *
 * What it holds is what `describe_configuration` reads, as rows keyed by what
 * never changes (a setting's key, a pipeline's and a stage's slug, a list's
 * key, a field's entity and key, a rule's event, a team dashboard's name, a
 * team view's list and name, a team target's period, currency and measure),
 * never by row id, so a file taken on one instance applies to another. A
 * pipeline's milestone steps and paper kinds name the pipeline by its slug.
 * Never in it: users, keys, tokens, records (leads, deals, contacts), and a
 * person's own views, layouts, dashboards and targets. A team view names the
 * owner it filters by with their sign-in address and its pipeline by slug
 * (`portableViewQuery`); applied, a filter that names nobody or nothing here
 * is dropped from the view and said in `warnings`.
 *
 * Applying matches by key: it adds what the instance lacks, renames, moves and
 * changes what differs, and archives (never deletes) what the file marks
 * archived. A row the file does not name is left as it is. A lead stage that
 * holds leads, or a stage or pipeline with open opportunities, is kept and
 * said so: the file cannot drop them. Always previewed first (a dry run), then
 * applied in one transaction.
 */
const SETUP_FORMAT = "fennec-setup";

/**
 * The settings a setup carries: every setting and the business clock, except
 * the ones that are not the instance's configuration. lead_stage_labels is the
 * lead stages' words, new_lead_alerts and partner_lead_alerts the notification
 * rules' older names, the three addresses name a user of this instance, the two image keys
 * are keys, and calendar_lead_status_from is when this instance switched the
 * calendar on. lead_sources_unsaved is the mark that the lead sources are
 * offered, not enforced, until an admin saves them.
 */
const LEFT_OUT = new Set([
  "lead_stage_labels",
  "new_lead_alerts",
  "partner_lead_alerts",
  "delivery_owner",
  "corsac_view_push_unowned",
  "referral_alert_email",
  "brandfetch_client_id",
  "logo_dev_key",
  "calendar_lead_status_from",
]);
const UNSAVED_MARK = "lead_sources_unsaved";
const CLOCK_KEYS: readonly string[] = ENVIRONMENT_SETTING_KEYS.filter((k) => k !== "allowed_email_domains" && k !== "disabled_modules");
const SETUP_SETTING_KEYS: readonly string[] = [...SETTING_KEYS, ...CLOCK_KEYS, UNSAVED_MARK].filter((k) => !LEFT_OUT.has(k));

/** A pipeline's own lists, named by the pipeline's slug in a file and by its id in the table. */
const PIPELINE_LISTS = ["milestone_step", "paper_kind"] as const;

const slug = z.string().min(1).max(100);
const text = z.string().max(4000);
const nullable = <T extends z.ZodTypeAny>(t: T) => t.nullable().default(null);

const SETUP = z.object({
  format: z.literal(SETUP_FORMAT),
  version: z.literal(1),
  exportedAt: z.string().optional(),
  settings: z.record(z.string(), text).default({}),
  brands: z
    .array(
      z.object({
        slug,
        name: z.string().min(1).max(200),
        fromEmail: nullable(text),
        fromName: nullable(text),
        signatoryName: nullable(text),
        signatoryTitle: nullable(text),
        signatoryEmail: nullable(text),
        logoUrl: nullable(text),
      }),
    )
    .default([]),
  pipelines: z.array(z.object({ slug, name: z.string().min(1).max(200), brand: slug, position: z.number().int(), active: z.boolean() })).default([]),
  stages: z
    .array(
      z.object({
        pipeline: slug,
        slug,
        name: z.string().min(1).max(200),
        position: z.number().int(),
        isWon: z.boolean(),
        isLost: z.boolean(),
        probability: nullable(z.number().int().min(0).max(100)),
        pulseHandoffTrigger: z.boolean(),
        role: nullable(slug),
        showsOwnName: z.boolean(),
        color: nullable(slug),
        rottingDays: nullable(z.number().int().min(0)),
        needsCompany: z.boolean().default(false),
        active: z.boolean(),
      }),
    )
    .default([]),
  optionLists: z
    .array(
      z.object({
        list: slug,
        key: slug,
        label: z.string().min(1).max(200),
        position: z.number().int(),
        active: z.boolean(),
        role: nullable(slug),
        pipeline: z.boolean().default(false),
        converts: z.boolean().default(false),
        onBoard: z.boolean().default(false),
        templateId: nullable(slug),
        // A call outcome's (migration 0195); absent in a file from before, which then leaves them as they are.
        offeredAt: z.enum(["before_meeting", "discovery"]).nullable().optional(),
        dialerWords: z.array(z.string().min(1).max(60)).max(50).optional(),
        voicemailWords: z.array(z.string().min(1).max(60)).max(50).optional(),
      }),
    )
    .default([]),
  picklists: z
    // minHeadcount: a company size band's "From (employees)" (PLAT-16); absent in a file made before it.
    .array(z.object({ list: slug, value: slug, label: nullable(text), color: nullable(slug), isDefault: z.boolean(), active: z.boolean(), minHeadcount: z.number().int().min(1).nullish() }))
    .default([]),
  customFields: z
    .array(
      z.object({
        entity: slug,
        key: slug,
        label: z.string().min(1).max(200),
        type: slug,
        options: z.array(z.object({ value: z.string(), label: z.string(), tone: z.string().nullish(), archived: z.boolean().optional() })).default([]),
        inList: z.boolean(),
        position: z.number().int(),
        target: nullable(slug),
        active: z.boolean(),
      }),
    )
    .default([]),
  notificationRules: z
    .array(z.object({ event: slug, audience: slug, channel: slug, enabled: z.boolean(), params: z.record(z.string(), z.unknown()).default({}) }))
    .default([]),
  dashboards: z
    .array(
      z.object({
        name: z.string().min(1).max(200),
        // A template keeps its own visibility, private included.
        visibility: z.enum(["org", "admins", "private"]),
        isTemplate: z.boolean(),
        filters: z.record(z.string(), z.unknown()).default({}),
        widgets: z.array(z.unknown()).default([]),
        tabs: z.array(z.unknown()).default([]),
      }),
    )
    .default([]),
  // The views everyone sees (smoke test): a list's saved query, by list and name.
  savedViews: z
    .array(z.object({ list: slug, name: z.string().min(1).max(60), query: z.string().max(2000) }))
    .default([]),
  // The team's targets, the business's numbers a new instance starts from; a rep's is that person's.
  targets: z
    .array(
      z.object({
        period: z.enum(["day", "week", "month", "quarter", "year"]),
        periodStart: nullable(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
        // A calling target counts calls and has no currency (stored as ""): soft-launch test, a file
        // downloaded after setting one was refused by the same instance's Apply.
        currency: z.string().regex(/^([A-Z]{3})?$/),
        measure: nullable(z.record(z.string(), z.unknown())),
        targetValueCentimes: nullable(z.string().regex(/^\d+$/)),
        targetValue: nullable(z.string().regex(/^\d+(\.\d+)?$/)),
      }),
    )
    .default([]),
});
export type Setup = z.infer<typeof SETUP>;
type PartName = Exclude<keyof Setup, "format" | "version" | "exportedAt" | "settings"> | "settings";
type Row = Record<string, unknown>;

/** One difference between a file and the instance. `kept`: the file archives it, and it is in use. */
export interface SetupChange {
  part: PartName;
  key: string;
  kind: "added" | "renamed" | "archived" | "restored" | "changed" | "kept";
  /** renamed: the old and new name; changed: the fields that differ; kept: why. */
  detail?: string;
}

export interface SetupResult {
  dryRun: boolean;
  changes: SetupChange[];
  /** What the file names that this instance has not, and what was left out for it. */
  warnings: string[];
  /** Per part, how many of each kind. */
  summary: Partial<Record<PartName, Partial<Record<SetupChange["kind"], number>>>>;
}

interface Ctx {
  actor: string;
  pipelineIds: Map<string, string>;
  pipelineSlugs: Map<string, string>;
  brandIds: Map<string, string>;
  dashboardIds: Map<string, string>;
  /** The pipelines the file names, which a dry run has not added yet. */
  filePipelines: Set<string>;
  /** …and their stages, as `<pipeline>/<stage>`. */
  fileStages: Set<string>;
  /** …and their own fields, which a team view's `cf.` filters may name. */
  fileFields: CustomField[];
}

interface Part {
  name: PartName;
  key(r: Row): string;
  /** The field a rename changes. */
  label?: string;
  read(tx: DbOrTx, ctx: Ctx): Promise<Row[]>;
  write(tx: DbOrTx, ctx: Ctx, r: Row, existed: boolean): Promise<void>;
  /** The file's row as this instance can hold it, saying what it had to leave out. */
  resolve?(tx: DbOrTx, ctx: Ctx, r: Row, warn: (warning: string) => void): Promise<Row>;
  /** Why the row cannot be archived now, or null. */
  inUse?(tx: DbOrTx, ctx: Ctx, r: Row): Promise<string | null>;
}

/** Archived stays archived since whenever it was; active clears it. */
const archivedAt = (active: unknown) => (active ? null : sql`coalesce(archived_at, now())`);
const isActive = (at: Date | null) => at === null;
const one = async (q: Promise<Array<{ n: number }>>) => Number((await q)[0]?.n ?? 0);
const holding = (n: number, one: string, many: string) => `holds ${n} ${n === 1 ? one : many}`;

/** A pipeline list's name in a file (`milestone_step:<slug>`) from its name in the table, or null for a pipeline that is gone. */
function fileList(list: string, ctx: Ctx): string | null {
  const kind = PIPELINE_LISTS.find((k) => list.startsWith(`${k}:`));
  if (!kind) return list;
  const pipeline = ctx.pipelineSlugs.get(list.slice(kind.length + 1));
  return pipeline ? `${kind}:${pipeline}` : null;
}
/** …and back, or null while its pipeline is still to be added (a dry run). */
function tableList(list: string, ctx: Ctx): string | null {
  const kind = PIPELINE_LISTS.find((k) => list.startsWith(`${k}:`));
  if (!kind) return list;
  const id = ctx.pipelineIds.get(list.slice(kind.length + 1));
  return id ? `${kind}:${id}` : null;
}

/** A person by their sign-in address, whatever its case; null for nobody. */
async function userByEmail(tx: DbOrTx, email: string) {
  const [u] = await tx.select({ id: users.id, email: users.email }).from(users).where(sql`lower(${users.email}) = ${email.toLowerCase()}`).limit(1);
  return u ?? null;
}

/**
 * A team view's query as a file carries it (smoke test): the owner it
 * filters by as their sign-in address and its pipeline by slug, never a row
 * id, so it means the same on another instance. Read after the pipelines
 * part, which fills `ctx.pipelineSlugs`.
 */
async function portableViewQuery(tx: DbOrTx, ctx: Ctx, query: string): Promise<string> {
  const params = new URLSearchParams(query);
  const owner = params.get("owner");
  if (owner && owner !== "unassigned") {
    const [u] = await tx.select({ email: users.email }).from(users).where(eq(users.id, owner)).limit(1);
    if (u) params.set("owner", u.email);
  }
  const pipeline = params.get("pipeline");
  const slug = pipeline && ctx.pipelineSlugs.get(pipeline);
  if (slug) params.set("pipeline", slug);
  return params.toString();
}

/** The record a relation field links to, by its target: on another instance it is nobody's. */
const LINK_TABLE = { lead: leads, contact: contacts, company: companies, deal: deals } as const;

/**
 * A team view's own-field filters and its board grouping or sort by one, on
 * the instance it is copied to (smoke test): each must name a field
 * this instance has or the file brings, with a value that field reads (a
 * dropdown's option, by value or label), and a relation's record must exist
 * here. Anything else is dropped and said, never kept to open on everything
 * or on nothing.
 */
async function portableCustomFilters(
  tx: DbOrTx,
  ctx: Ctx,
  list: string,
  params: URLSearchParams,
  drop: (param: string, why: string) => void,
): Promise<void> {
  const entity = isViewList(list) ? VIEW_ENTITY[list] : undefined;
  if (!entity) return;
  const fields = new Map((await activeCustomFields(tx, entity)).map((f) => [f.key, f]));
  for (const f of ctx.fileFields) if (f.entity === entity && !fields.has(f.key)) fields.set(f.key, f);
  for (const name of [...new Set(params.keys())].filter((k) => k.startsWith("cf."))) {
    const value = params.get(name) ?? "";
    try {
      checkCustomFilters([...fields.values()], { [name]: value });
    } catch (error) {
      if (!(error instanceof CustomFieldError)) throw error;
      drop(name, fields.has(name.slice(3)) ? `“${value}” is not a value of that field here.` : `no field ${name.slice(3)} here.`);
      continue;
    }
    const field = fields.get(name.slice(3))!;
    const table = field.type === "relation" && field.target ? LINK_TABLE[field.target] : null;
    if (table && value.trim() !== "-" && !(await tx.select({ id: table.id }).from(table).where(eq(table.id, value.trim())).limit(1)).length) {
      drop(name, `no ${RECORD_NOUN[field.target!]} ${value.trim()} here.`);
    }
  }
  for (const param of ["group", "sort"]) {
    const by = params.get(param);
    if (by?.startsWith("cf.") && !fields.has(by.slice(3))) drop(param, `no field ${by.slice(3)} here.`);
  }
}

/** The records a team view may filter by: on another instance they are nobody's, so the filter goes. */
const VIEW_RECORDS = [
  { param: "partner", table: partners, what: "partner" },
  { param: "companyId", table: companies, what: "company" },
] as const;

const PARTS: Part[] = [
  {
    name: "settings",
    key: (r) => String(r.key),
    async read(tx) {
      const rows = await tx.select({ key: appSettings.key, value: appSettings.value }).from(appSettings).where(inArray(appSettings.key, [...SETUP_SETTING_KEYS]));
      return rows.map((r) => ({ key: r.key, value: r.value }));
    },
    async write(tx, ctx, r) {
      const value = String(r.value);
      await tx
        .insert(appSettings)
        .values({ key: String(r.key), value, updatedBy: ctx.actor })
        .onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: new Date(), updatedBy: ctx.actor } });
    },
  },
  {
    name: "brands",
    key: (r) => String(r.slug),
    label: "name",
    async read(tx, ctx) {
      const rows = await tx.select().from(brands);
      for (const b of rows) ctx.brandIds.set(b.slug, b.id);
      return rows.map(({ slug, name, fromEmail, fromName, signatoryName, signatoryTitle, signatoryEmail, logoUrl }) => ({
        slug, name, fromEmail, fromName, signatoryName, signatoryTitle, signatoryEmail, logoUrl,
      }));
    },
    async write(tx, ctx, r, existed) {
      const { slug: key, ...fields } = r as Setup["brands"][number];
      if (existed) await tx.update(brands).set(fields).where(eq(brands.slug, key));
      else {
        const id = newId("brd");
        await tx.insert(brands).values({ id, slug: key, ...fields });
        ctx.brandIds.set(key, id);
      }
    },
  },
  {
    name: "pipelines",
    key: (r) => String(r.slug),
    label: "name",
    async read(tx, ctx) {
      const [rows, brandRows] = await Promise.all([tx.select().from(pipelines), tx.select({ id: brands.id, slug: brands.slug }).from(brands)]);
      const brandSlug = new Map(brandRows.map((b) => [b.id, b.slug]));
      for (const p of rows) (ctx.pipelineIds.set(p.slug, p.id), ctx.pipelineSlugs.set(p.id, p.slug));
      return rows.map((p) => ({ slug: p.slug, name: p.name, brand: brandSlug.get(p.brandId) ?? p.brandId, position: p.position, active: isActive(p.archivedAt) }));
    },
    async write(tx, ctx, r, existed) {
      const p = r as Setup["pipelines"][number];
      const brandId = ctx.brandIds.get(p.brand);
      if (!brandId) throw new SettingsError(`The pipeline ${p.slug} names the brand ${p.brand}, which neither the file nor this instance has.`);
      const fields = { name: p.name, brandId, position: p.position, archivedAt: archivedAt(p.active) };
      if (existed) await tx.update(pipelines).set(fields).where(eq(pipelines.slug, p.slug));
      else {
        const id = newId("pip");
        await tx.insert(pipelines).values({ id, slug: p.slug, ...fields });
        (ctx.pipelineIds.set(p.slug, id), ctx.pipelineSlugs.set(id, p.slug));
      }
    },
    inUse: async (tx, ctx, r) => {
      const id = ctx.pipelineIds.get(String(r.slug));
      const n = id ? await one(tx.select({ n: sql<number>`count(*)` }).from(deals).where(sql`${deals.pipelineId} = ${id} AND ${deals.status} = 'open'`)) : 0;
      return n ? holding(n, "open opportunity", "open opportunities") : null;
    },
  },
  {
    name: "stages",
    key: (r) => `${r.pipeline}/${r.slug}`,
    label: "name",
    async read(tx, ctx) {
      const rows = await tx.select().from(pipelineStages);
      return rows.flatMap((s) => {
        const pipeline = ctx.pipelineSlugs.get(s.pipelineId);
        if (!pipeline) return [];
        const { slug: key, name, position, isWon, isLost, probability, pulseHandoffTrigger, role, showsOwnName, color, rottingDays, needsCompany } = s;
        return [{ pipeline, slug: key, name, position, isWon, isLost, probability, pulseHandoffTrigger, role, showsOwnName, color, rottingDays, needsCompany, active: isActive(s.archivedAt) }];
      });
    },
    async write(tx, ctx, r, existed) {
      const { pipeline, slug: key, active, ...rest } = r as Setup["stages"][number];
      const pipelineId = ctx.pipelineIds.get(pipeline);
      if (!pipelineId) throw new SettingsError(`The stage ${key} names the pipeline ${pipeline}, which neither the file nor this instance has.`);
      const fields = { ...rest, role: rest.role as never, color: rest.color as never, archivedAt: archivedAt(active) };
      // One stage a pipeline hands over to Pulse: the file's moves it there.
      if (rest.pulseHandoffTrigger) await tx.update(pipelineStages).set({ pulseHandoffTrigger: false }).where(sql`${pipelineStages.pipelineId} = ${pipelineId} AND ${pipelineStages.slug} <> ${key}`);
      if (existed) await tx.update(pipelineStages).set(fields).where(sql`${pipelineStages.pipelineId} = ${pipelineId} AND ${pipelineStages.slug} = ${key}`);
      else await tx.insert(pipelineStages).values({ id: newId("stg"), pipelineId, slug: key, ...fields });
    },
    inUse: async (tx, ctx, r) => {
      const pipelineId = ctx.pipelineIds.get(String(r.pipeline));
      if (!pipelineId) return null;
      const n = await one(
        tx
          .select({ n: sql<number>`count(*)` })
          .from(deals)
          .innerJoin(pipelineStages, eq(pipelineStages.id, deals.stageId))
          .where(sql`${pipelineStages.pipelineId} = ${pipelineId} AND ${pipelineStages.slug} = ${String(r.slug)} AND ${deals.status} = 'open'`),
      );
      return n ? holding(n, "open opportunity", "open opportunities") : null;
    },
  },
  {
    name: "optionLists",
    key: (r) => `${r.list}/${r.key}`,
    label: "label",
    async read(tx, ctx) {
      const rows = await tx.select().from(optionListItems);
      return rows.flatMap((o) => {
        const list = fileList(o.list, ctx);
        if (!list) return [];
        const outcome = o.list === "call_outcome" ? { offeredAt: o.offeredAt, dialerWords: o.dialerWords, voicemailWords: o.voicemailWords } : {};
        return [{ list, key: o.key, label: o.label, position: o.position, active: o.active, role: o.role, pipeline: o.pipeline, converts: o.converts, onBoard: o.onBoard, templateId: o.templateId, ...outcome }];
      });
    },
    async write(tx, ctx, r) {
      const { list: named, ...item } = r as Setup["optionLists"][number];
      const list = tableList(named, ctx);
      if (!list) throw new SettingsError(`The list ${named} names a pipeline that neither the file nor this instance has.`);
      const { key: _key, ...fields } = item;
      await tx
        .insert(optionListItems)
        .values({ list, ...item })
        .onConflictDoUpdate({ target: [optionListItems.list, optionListItems.key], set: { ...fields, updatedAt: new Date() } });
    },
    // What "Edit list…" keeps, it keeps: a lead stage a rule asks for, or one holding leads, and an option a rule names.
    inUse: async (tx, _ctx, r) => {
      const list = String(r.list);
      if (list === "lead_stage") {
        const locked = stageLockReason((r.role as LeadStageRole | null) ?? null);
        if (locked) return locked;
        const n = await one(tx.select({ n: sql<number>`count(*)` }).from(leads).where(eq(leads.status, String(r.key))));
        return n ? `${holding(n, "lead", "leads")}: move them to another stage first` : null;
      }
      const item = isOptionListName(list) ? (await optionList(tx, list)).find((i) => i.key === r.key) : undefined;
      return item?.system ? "a rule names it, so it stays on the list" : null;
    },
  },
  {
    name: "picklists",
    key: (r) => `${r.list}/${r.value}`,
    label: "label",
    async read(tx) {
      const rows = await tx.select().from(picklistOptions);
      return rows.map((o) => ({ list: o.list, value: o.value, label: o.label, color: o.color, isDefault: o.isDefault, active: isActive(o.archivedAt), ...(o.minHeadcount !== null ? { minHeadcount: o.minHeadcount } : {}) }));
    },
    async write(tx, _ctx, r) {
      const { active, ...o } = r as Setup["picklists"][number];
      const fields = {
        label: o.label,
        color: o.color,
        isDefault: o.isDefault,
        archivedAt: archivedAt(active),
        ...(o.minHeadcount !== undefined ? { minHeadcount: o.minHeadcount } : {}),
        updatedAt: new Date(),
      };
      // One default a list: the file's takes it.
      if (o.isDefault) await tx.update(picklistOptions).set({ isDefault: false }).where(sql`${picklistOptions.list} = ${o.list} AND ${picklistOptions.value} <> ${o.value}`);
      await tx
        .insert(picklistOptions)
        .values({ list: o.list, value: o.value, ...fields })
        .onConflictDoUpdate({ target: [picklistOptions.list, picklistOptions.value], set: fields });
    },
  },
  {
    name: "customFields",
    key: (r) => `${r.entity}/${r.key}`,
    label: "label",
    async read(tx) {
      const rows = await tx.select().from(customFieldDefs);
      return rows.map((f) => ({
        entity: f.entity, key: f.key, label: f.label, type: f.type, options: f.options, inList: f.inList, position: f.position, target: f.target, active: isActive(f.archivedAt),
      }));
    },
    async write(tx, _ctx, r, existed) {
      const { entity, key, active, ...rest } = r as Setup["customFields"][number];
      const fields = { ...rest, options: rest.options as never, archivedAt: archivedAt(active), updatedAt: new Date() };
      if (existed) await tx.update(customFieldDefs).set(fields).where(sql`${customFieldDefs.entity} = ${entity} AND ${customFieldDefs.key} = ${key}`);
      else await tx.insert(customFieldDefs).values({ id: newId("cf"), entity, key, ...fields });
    },
  },
  {
    name: "notificationRules",
    key: (r) => String(r.event),
    async read(tx) {
      const rows = await tx.select().from(notificationRules);
      return rows.map((n) => ({ event: n.event, audience: n.audience, channel: n.channel, enabled: n.enabled, params: n.params }));
    },
    async write(tx, ctx, r) {
      const { event, ...rule } = r as Setup["notificationRules"][number];
      const fields = { ...rule, updatedAt: new Date(), updatedBy: ctx.actor };
      await tx.insert(notificationRules).values({ event, ...fields }).onConflictDoUpdate({ target: notificationRules.event, set: fields });
    },
  },
  {
    // The team's dashboards and templates; a private one is its owner's.
    name: "dashboards",
    key: (r) => String(r.name),
    async read(tx, ctx) {
      const rows = await tx.select().from(dashboards).where(sql`${dashboards.visibility} <> 'private' OR ${dashboards.isTemplate}`).orderBy(dashboards.createdAt, dashboards.id);
      // ponytail: a team dashboard is matched by its name; two of one name keep the first.
      return rows.flatMap((d) => {
        if (ctx.dashboardIds.has(d.name)) return [];
        ctx.dashboardIds.set(d.name, d.id);
        return [{ name: d.name, visibility: d.visibility, isTemplate: d.isTemplate, filters: d.filters, widgets: d.widgets, tabs: d.tabs }];
      });
    },
    async write(tx, ctx, r, existed) {
      const { name, ...d } = r as Setup["dashboards"][number];
      const id = ctx.dashboardIds.get(name);
      if (existed && id) {
        await tx.update(dashboards).set({ ...d, version: sql`${dashboards.version} + 1`, updatedAt: new Date(), updatedBy: ctx.actor }).where(eq(dashboards.id, id));
      } else await tx.insert(dashboards).values({ id: newId("dsh"), name, ownerId: ctx.actor, updatedBy: ctx.actor, ...d });
    },
  },
  {
    name: "savedViews",
    key: (r) => `${String(r.list)}/${String(r.name)}`,
    async read(tx, ctx) {
      const rows = await tx.select().from(savedViews).where(eq(savedViews.visibility, "org")).orderBy(savedViews.createdAt, savedViews.id);
      return Promise.all(rows.map(async (v) => ({ list: v.list, name: v.name, query: await portableViewQuery(tx, ctx, v.query) })));
    },
    // An older file names people by id: the same as an address where the person is here.
    async resolve(tx, ctx, r, warn) {
      const params = new URLSearchParams(String(r.query));
      const drop = (param: string, what: string) => {
        warn(`Team view “${String(r.name)}”: ${param} filter dropped: no ${what} here.`);
        params.delete(param);
      };
      const owner = params.get("owner");
      if (owner && owner !== "unassigned") {
        const u = owner.includes("@") ? await userByEmail(tx, owner) : (await tx.select({ email: users.email }).from(users).where(eq(users.id, owner)).limit(1))[0];
        if (u) params.set("owner", u.email);
        else drop("owner", `person ${owner}`);
      }
      const pipeline = params.get("pipeline");
      if (pipeline) {
        const slug = ctx.pipelineSlugs.get(pipeline) ?? pipeline;
        if (ctx.pipelineIds.has(slug) || ctx.filePipelines.has(slug)) params.set("pipeline", slug);
        else drop("pipeline", `pipeline ${pipeline}`);
      }
      // The list honours a stage of the pipeline it shows; with none named, one of any.
      const stage = params.get("stage");
      if (stage) {
        const inPipeline = params.get("pipeline");
        const here = await tx
          .select({ id: pipelineStages.id })
          .from(pipelineStages)
          .innerJoin(pipelines, eq(pipelines.id, pipelineStages.pipelineId))
          .where(and(eq(pipelineStages.slug, stage), inPipeline ? eq(pipelines.slug, inPipeline) : undefined))
          .limit(1);
        const inFile = [...ctx.fileStages].some((k) => (inPipeline ? k === `${inPipeline}/${stage}` : k.endsWith(`/${stage}`)));
        if (!here.length && !inFile) drop("stage", `stage ${stage}${inPipeline ? ` in pipeline ${inPipeline}` : ""}`);
      }
      for (const { param, table, what } of VIEW_RECORDS) {
        const id = params.get(param);
        if (id && !(await tx.select({ id: table.id }).from(table).where(eq(table.id, id)).limit(1)).length) drop(param, `${what} ${id}`);
      }
      await portableCustomFilters(tx, ctx, String(r.list), params, (param, why) => {
        warn(`Team view “${String(r.name)}”: ${param} dropped: ${why}`);
        params.delete(param);
      });
      return { ...r, query: params.toString() };
    },
    async write(tx, ctx, r, existed) {
      const { list, name } = r as Setup["savedViews"][number];
      if (!isViewList(list)) throw new SettingsError(`A setup's view “${name}” is of ${list}, which has no views.`);
      // The owner back to this instance's id (`resolve` found them), then the
      // list's own params only, as save_view keeps them.
      const params = new URLSearchParams(String(r.query));
      const owner = params.get("owner");
      if (owner?.includes("@")) {
        const u = await userByEmail(tx, owner);
        if (u) params.set("owner", u.id);
        else params.delete("owner");
      }
      const query = viewQuery(list, params).query;
      const where = and(eq(savedViews.list, list), eq(savedViews.name, name), eq(savedViews.visibility, "org"));
      if (existed) await tx.update(savedViews).set({ query, updatedAt: new Date() }).where(where);
      else await tx.insert(savedViews).values({ id: newId("vw"), list, name, query, ownerId: ctx.actor, visibility: "org" });
    },
  },
  {
    name: "targets",
    key: (r) => [r.period, r.periodStart ?? "standing", r.currency, r.measure ? canonical(r.measure) : "revenue"].join("/"),
    async read(tx) {
      const rows = await tx.select().from(salesTargets).where(isNull(salesTargets.ownerId)).orderBy(salesTargets.createdAt, salesTargets.id);
      return rows.map((t) => ({
        period: t.period,
        periodStart: t.periodStart,
        currency: t.currency,
        measure: t.measure ?? null,
        targetValueCentimes: t.targetValueCentimes?.toString() ?? null,
        targetValue: t.targetValue,
      }));
    },
    async write(tx, _ctx, r) {
      const t = r as Setup["targets"][number];
      const values = { targetValueCentimes: t.targetValueCentimes === null ? null : BigInt(t.targetValueCentimes), targetValue: t.targetValue, updatedAt: new Date() };
      await tx
        .insert(salesTargets)
        .values({ id: newId("tgt"), ownerId: null, period: t.period, periodStart: t.periodStart, currency: t.currency, measure: t.measure, ...values })
        .onConflictDoUpdate({
          target: [salesTargets.ownerId, salesTargets.period, salesTargets.periodStart, salesTargets.currency, salesTargets.measureKey],
          set: values,
        });
    },
  },
];

/** Key order fixed, so two equal rows read as equal JSON whatever order their fields came in. */
const canonical = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));

const newCtx = (actor: string): Ctx => ({ actor, pipelineIds: new Map(), pipelineSlugs: new Map(), brandIds: new Map(), dashboardIds: new Map(), filePipelines: new Set(), fileStages: new Set(), fileFields: [] });

/** Rows of one part as a file holds them: settings as one object, the rest as lists. */
const partRows = (setup: Setup, part: PartName): Row[] =>
  part === "settings" ? Object.entries(setup.settings).map(([key, value]) => ({ key, value })) : (setup[part] as Row[]);

/** The instance's setup, as `exportSetup` writes it and `applySetup` reads it. */
export async function exportSetup(tx: DbOrTx, now = new Date()): Promise<Setup> {
  const ctx = newCtx("");
  const out: Record<string, unknown> = { format: SETUP_FORMAT, version: 1, exportedAt: now.toISOString() };
  for (const part of PARTS) {
    const rows = (await part.read(tx, ctx)).sort((a, b) => part.key(a).localeCompare(part.key(b)));
    out[part.name] = part.name === "settings" ? Object.fromEntries(rows.map((r) => [r.key, r.value])) : rows;
  }
  return out as Setup;
}

/** A file's text or object as a setup, or a refusal that says what is wrong with it. */
function parseSetup(input: unknown): Setup {
  let value = input;
  if (typeof input === "string") {
    try {
      value = JSON.parse(input);
    } catch {
      throw new SettingsError("That file is not JSON. Download a setup from Settings, Workspace, or with export_configuration, and apply that.");
    }
  }
  const parsed = SETUP.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new SettingsError(`That is not a Fennec setup: ${issue.path.join(".") || "the file"}: ${issue.message}.`);
  }
  for (const [key, value] of Object.entries(parsed.data.settings)) {
    if (!SETUP_SETTING_KEYS.includes(key)) throw new SettingsError(`A setup does not carry the setting ${key}.`);
    const refusal = key === UNSAVED_MARK ? (value === "true" ? null : `${key} is "true" or absent.`) : storedSettingRefusal(key, value);
    if (refusal) throw new SettingsError(`The setting ${key} in that file: ${refusal}`);
  }
  return parsed.data;
}

/**
 * What applying `setup` changes, and with `dryRun: false` the change itself, in
 * the caller's transaction. Parts go in order (brands before the pipelines that
 * name them, pipelines before their stages and lists), so a dry run reads a
 * row the file would add first as added too.
 */
export async function applySetup(tx: DbOrTx, actorUserId: string, input: unknown, opts: { dryRun: boolean }): Promise<SetupResult> {
  const setup = parseSetup(input);
  const ctx = newCtx(actorUserId);
  ctx.filePipelines = new Set(setup.pipelines.map((p) => p.slug));
  ctx.fileStages = new Set(setup.stages.map((st) => `${st.pipeline}/${st.slug}`));
  ctx.fileFields = setup.customFields
    .filter((f) => f.active && isCustomEntity(f.entity) && isCustomFieldType(f.type))
    .map((f, i) => ({
      id: `file:${f.entity}/${f.key}`,
      entity: f.entity as CustomEntity,
      key: f.key,
      label: f.label,
      type: f.type as CustomFieldType,
      options: f.options.map((o) => ({ value: o.value, label: o.label, archived: o.archived ?? false })),
      inList: f.inList,
      position: i,
      archived: false,
      target: (f.target as LinkTarget | null) ?? null,
    }));
  const changes: SetupChange[] = [];
  const warnings: string[] = [];
  for (const part of PARTS) {
    const current = new Map((await part.read(tx, ctx)).map((r) => [part.key(r), r]));
    for (const wanted of partRows(setup, part.name)) {
      let row = part.resolve ? await part.resolve(tx, ctx, wanted, (w) => warnings.push(w)) : wanted;
      const key = part.key(row);
      const before = current.get(key);
      const found: SetupChange[] = [];
      if (!before) found.push({ part: part.name, key, kind: "added" });
      else {
        if (part.label && before[part.label] !== row[part.label]) {
          found.push({ part: part.name, key, kind: "renamed", detail: `${String(before[part.label] ?? "")} → ${String(row[part.label] ?? "")}` });
        }
        if (before.active === true && row.active === false) {
          const why = (await part.inUse?.(tx, ctx, before)) ?? null;
          // Kept rather than dropped: archiving it would strand what it holds.
          if (why) (row = { ...row, active: true }), found.push({ part: part.name, key, kind: "kept", detail: why });
          else found.push({ part: part.name, key, kind: "archived" });
        }
        if (before.active === false && row.active === true) found.push({ part: part.name, key, kind: "restored" });
        const fields = Object.keys(row).filter((f) => f !== part.label && f !== "active" && canonical(row[f]) !== canonical(before[f]));
        if (fields.length) found.push({ part: part.name, key, kind: "changed", detail: fields.join(", ") });
      }
      changes.push(...found);
      if (!opts.dryRun && found.some((c) => c.kind !== "kept")) await part.write(tx, ctx, row, !!before);
    }
  }
  const summary: SetupResult["summary"] = {};
  for (const c of changes) {
    const counts = (summary[c.part] ??= {});
    counts[c.kind] = (counts[c.kind] ?? 0) + 1;
  }
  if (!opts.dryRun && changes.length) {
    await writeAudit(tx, { actorUserId, action: "configuration.applied", entityType: "configuration", entityId: "setup", before: null, after: { summary } });
  }
  return { dryRun: opts.dryRun, changes, summary, warnings };
}
