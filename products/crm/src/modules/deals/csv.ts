import { and, eq, sql } from "drizzle-orm";
import { parseAmountToCentimes } from "@/common/money";
import { normalizeEmail, normalizePhone } from "@/common/normalize";
import type { DbOrTx } from "@/db/client";
import { deals } from "@/db/schema";
import { guessMapping, parseCsv, rowToContactInput, CsvImportError, type CsvField } from "@/modules/capture/csv";
import {
  cellOf,
  csvDay,
  csvInstant,
  DATE_SHAPE,
  importColumns,
  importRecordRows,
  importUsers,
  userNamed,
  type ImportUser,
  type RecordImportTally,
} from "@/modules/capture/record-csv";
import { findByNormalizedIdentity } from "@/modules/contacts/repository";
import { ContactError, createOrMergeContact, findOrCreateCompany } from "@/modules/contacts/service";
import type { ContactInput } from "@/modules/contacts/validation";
import { activeCustomFields, setCustomValues } from "@/modules/custom-fields/service";
import { CustomFieldError, mapCustomHeaders, rowCustomValues, type CustomColumn, type CustomField } from "@/modules/custom-fields/values";
import { enforceRequired, RequiredFieldsError } from "@/modules/data-model/required";
import { renameRecords, type RecordNouns } from "@/modules/leads/noun";
import { defaultPipeline, listPipelinesWithStages, type PipelineWithStages, type Stage } from "@/modules/pipelines/service";
import { optionList, type OptionItem } from "@/modules/settings/option-lists";
import { getSettings, SettingsError } from "@/modules/settings/registry";
import { createDeal, DealError, moveDealStage } from "./service";

/**
 * Each row's contact is found or made by email or mobile (`createOrMergeContact`), its company by name. A
 * won or lost row is history: made on the day it opened, then moved to its closing stage on the day it
 * closed, quietly, so no rule, prediction, kickoff or Pulse handoff reacts and it never counts as opened
 * or won this month. A won row the service would still refuse is refused in the service's words, never
 * forced. The export's headings map straight back in (`dealsToCsv`).
 */

const PERSON = ["fullName", "firstName", "lastName", "email", "phone", "companyName"] as const;

const DEAL_CSV_FIELDS = [
  "title",
  "pipeline",
  "stage",
  "owner",
  "value",
  "currency",
  "expectedClose",
  "openedOn",
  "closedOn",
  "lostReason",
  "location",
  ...PERSON,
  "skip",
] as const;
export type DealCsvField = (typeof DEAL_CSV_FIELDS)[number];

/** The opportunity's own words first, then the person's. */
export function guessDealMapping(headers: readonly string[]): DealCsvField[] {
  return headers.map((raw) => {
    const h = raw.trim().toLowerCase();
    if (/^((deal|opportunity|opportunité)( name| title)?|title|name of the (deal|opportunity)|subject|titre)$/.test(h)) return "title";
    if (/pipeline/.test(h)) return "pipeline";
    if (/^((deal |opportunity )?stage|étape|etape)$/.test(h)) return "stage";
    if (/(owner|sales ?rep|^rep$|assigned to|account manager|propriétaire)/.test(h)) return "owner";
    if (/(currenc|^devise$)/.test(h)) return "currency";
    if (/(^value$|amount|deal size|deal value|^montant|^valeur)/.test(h)) return "value";
    if (/(lost reason|reason lost|why lost|raison)/.test(h)) return "lostReason";
    if (/(closed (on|at|date)|(won|lost) (on|at|date)|date (closed|won|lost))/.test(h)) return "closedOn";
    if (/^((created|opened)( on| at| date)?|(create|creation|open) date|date (created|opened)|créé( le)?|date de création)$/.test(h)) return "openedOn";
    if (/(close date|expected close|closing date|^close$|clôture|cloture)/.test(h)) return "expectedClose";
    if (/(region|location|country|pays)/.test(h)) return "location";
    // "Contact first name", as this import's own field is called.
    const person = guessMapping([h.replace(/^contact[ _]+/, "")])[0];
    return (PERSON as readonly string[]).includes(person ?? "") ? (person as DealCsvField) : "skip";
  });
}

/**
 * `{ stage: { "Appointment Scheduled": "Discovery" } }`. The target must be a stage, pipeline or person
 * the instance has: a map never makes one, and a value it does not list is read as it stands.
 */
export type DealValueMap = Partial<Record<"pipeline" | "stage" | "owner", Readonly<Record<string, string>>>>;

/** Read once; every row is checked against it. */
export interface DealImportContext {
  pipelines: PipelineWithStages[];
  defaultPipelineId: string | null;
  users: ImportUser[];
  fields: CustomField[];
  currencies: string[];
  regions: OptionItem[];
  nouns: RecordNouns;
  valueMap?: DealValueMap;
}

async function dealImportContext(db: DbOrTx, valueMap: DealValueMap = {}): Promise<DealImportContext> {
  const [pipelines, fallback, users, fields, settings, regions] = await Promise.all([
    listPipelinesWithStages(db),
    defaultPipeline(db),
    importUsers(db),
    activeCustomFields(db, "deal"),
    getSettings(db),
    optionList(db, "region"),
  ]);
  return {
    pipelines,
    defaultPipelineId: fallback?.id ?? null,
    users,
    fields,
    currencies: settings.currencies,
    regions: regions.filter((r) => r.active),
    nouns: settings,
    valueMap,
  };
}

/** The caller's map, case-insensitively, else the text as it stands. */
function mappedValue(ctx: DealImportContext, field: keyof DealValueMap, text: string): string {
  const map = ctx.valueMap?.[field];
  if (!map || !text) return text;
  const hit = Object.entries(map).find(([from]) => said(from) === said(text));
  return hit ? hit[1].trim() : text;
}

interface DealRowPlan {
  title: string;
  pipeline: PipelineWithStages;
  stage: Stage;
  /** The stage itself, or the first open stage for a won or lost row. */
  openStage: Stage;
  ownerId: string | null;
  value?: string;
  currency?: string;
  expectedClose?: string;
  /** A won or lost row only, as an instant. */
  closedAt?: Date;
  /** As an instant, when the row says. */
  openedAt?: Date;
  lostReason?: string;
  location?: string;
  person: ContactInput;
  companyName?: string;
  custom: Record<string, unknown>;
}

const said = (text: string) => text.trim().toLowerCase();
const named = <T extends { name: string; slug: string }>(items: readonly T[], text: string) =>
  items.find((i) => said(i.name) === said(text) || i.slug === said(text));

/** Its plan, or the reason it cannot be imported (in the default words; the caller renames). */
export function planDealRow(ctx: DealImportContext, row: string[], columns: readonly string[], now = new Date()): { plan: DealRowPlan } | { problem: string } {
  const get = (field: DealCsvField, max?: number) => cellOf(row, columns, field, max);
  const title = get("title", 300);
  if (!title) return { problem: "No title: map the opportunity's title" };

  const pipelineSaid = mappedValue(ctx, "pipeline", get("pipeline"));
  const pipeline = pipelineSaid ? named(ctx.pipelines, pipelineSaid) : ctx.pipelines.find((p) => p.id === ctx.defaultPipelineId);
  if (!pipeline) {
    return {
      problem: pipelineSaid
        ? `No pipeline is called “${pipelineSaid}”: ${ctx.pipelines.map((p) => p.name).join(", ")}`
        : "There is no pipeline to import into",
    };
  }
  const openStage = pipeline.stages.find((s) => !s.isWon && !s.isLost);
  if (!openStage) return { problem: `${pipeline.name} has no open stage` };
  const stageSaid = mappedValue(ctx, "stage", get("stage"));
  const stage = stageSaid ? named(pipeline.stages, stageSaid) : openStage;
  if (!stage) return { problem: `${pipeline.name} has no stage called “${stageSaid}”: ${pipeline.stages.map((s) => s.name).join(", ")}` };

  const ownerSaid = mappedValue(ctx, "owner", get("owner"));
  const owner = ownerSaid ? userNamed(ctx.users, ownerSaid, false) : null;
  if (owner && "error" in owner) return { problem: owner.error };

  const value = get("value", 30) || undefined;
  if (value) {
    try {
      parseAmountToCentimes(value);
    } catch {
      return { problem: `“${value}” is not an amount, such as 12 500.50` };
    }
  }
  const currency = get("currency", 3).toUpperCase() || undefined;
  if (currency && !ctx.currencies.includes(currency)) {
    return { problem: `${currency} is not one of this workspace's currencies: ${ctx.currencies.join(", ")}` };
  }

  const closeSaid = get("expectedClose");
  const expectedClose = closeSaid ? csvDay(closeSaid) : null;
  if (closeSaid && !expectedClose) return { problem: `Close date “${closeSaid}” is not a date: ${DATE_SHAPE}` };

  let closedAt: Date | undefined;
  if (stage.isWon || stage.isLost) {
    const closedSaid = get("closedOn") || closeSaid;
    if (!closedSaid) return { problem: `A ${stage.isWon ? "won" : "lost"} opportunity needs the day it closed: map Closed on or Close date` };
    const at = csvInstant(closedSaid, "close");
    if (!at) return { problem: `Closed on “${closedSaid}” is not a date: ${DATE_SHAPE}` };
    if (csvInstant(closedSaid, "start")! > now) return { problem: `Closed on “${closedSaid}” is in the future` };
    closedAt = at > now ? now : at;
  }

  const openedSaid = get("openedOn");
  const openedAt = openedSaid ? csvInstant(openedSaid, "start") : null;
  if (openedSaid && !openedAt) return { problem: `Opened on “${openedSaid}” is not a date: ${DATE_SHAPE}` };
  if (openedAt && openedAt > now) return { problem: `Opened on “${openedSaid}” is in the future` };
  if (openedAt && closedAt && openedAt > closedAt) return { problem: `Opened on “${openedSaid}” is after the day it closed` };

  const regionSaid = get("location", 120);
  let location: string | undefined = regionSaid || undefined;
  if (regionSaid && ctx.regions.length > 0) {
    const region = ctx.regions.find((r) => said(r.key) === said(regionSaid) || said(r.label) === said(regionSaid));
    if (!region) return { problem: `“${regionSaid}” is not one of the regions: ${ctx.regions.map((r) => r.label).join(", ")}` };
    location = region.key;
  }

  const person = rowToContactInput(row, columns.map((c) => ((PERSON as readonly string[]).includes(c) ? c : "skip")) as CsvField[]);
  if ("error" in person) return { problem: `Contact: ${person.error}` };
  const custom = rowCustomValues(row, columns, ctx.fields);
  if ("error" in custom) return { problem: custom.error };

  return {
    plan: {
      title,
      pipeline,
      stage,
      openStage: stage.isWon || stage.isLost ? openStage : stage,
      ownerId: owner?.id ?? null,
      value,
      currency,
      expectedClose: expectedClose ?? undefined,
      closedAt,
      openedAt: openedAt ?? undefined,
      lostReason: stage.isLost ? get("lostReason") || undefined : undefined,
      location,
      person,
      companyName: person.companyName,
      custom: custom.values,
    },
  };
}

/** By title, in the same pipeline: what a re-import of one file finds. */
async function heldDeal(db: DbOrTx, contactId: string, pipelineId: string, title: string) {
  const [hit] = await db
    .select({ id: deals.id })
    .from(deals)
    .where(and(eq(deals.contactId, contactId), eq(deals.pipelineId, pipelineId), sql`lower(trim(${deals.title})) = lower(${title})`))
    .limit(1);
  return hit ?? null;
}

export interface DealRowPreview {
  index: number;
  problem: string | null;
  /** The opportunity a row would repeat: skipped, not imported twice. */
  known: string | null;
  title: string;
  stage: string;
  contact: string;
  company: string;
  value: string;
}

/** Each problem as the import would refuse it, or the opportunity the row would repeat. */
export async function previewDealImport(
  db: DbOrTx,
  rows: readonly string[][],
  columns: readonly string[],
  valueMap: DealValueMap = {},
): Promise<DealRowPreview[]> {
  const ctx = await dealImportContext(db, valueMap);
  const words = (text: string) => renameRecords(text, ctx.nouns);
  const out: DealRowPreview[] = [];
  for (const [index, row] of rows.entries()) {
    const checked = planDealRow(ctx, [...row], columns);
    const cell = (f: DealCsvField) => cellOf(row, columns, f, 120);
    const base = {
      index,
      title: cell("title") || row.join(" ").slice(0, 60),
      contact: cell("fullName") || [cell("firstName"), cell("lastName")].join(" ").trim() || cell("email"),
      company: cell("companyName"),
      value: [cell("value"), cell("currency")].filter(Boolean).join(" "),
    };
    if ("problem" in checked) {
      out.push({ ...base, stage: cell("stage"), problem: words(checked.problem), known: null });
      continue;
    }
    const { plan } = checked;
    const contact = await findByNormalizedIdentity(db, normalizeEmail(plan.person.email), normalizePhone(plan.person.phone));
    const held = contact ? await heldDeal(db, contact.id, plan.pipeline.id, plan.title) : null;
    out.push({ ...base, stage: `${plan.pipeline.name} · ${plan.stage.name}`, problem: null, known: held ? words("Already here") : null });
  }
  return out;
}

/** A service's refusal is the row's reason; anything else fails the import. */
function refusal(err: unknown): string | null {
  return err instanceof DealError ||
    err instanceof RequiredFieldsError ||
    err instanceof CustomFieldError ||
    err instanceof ContactError ||
    err instanceof SettingsError
    ? err.message
    : null;
}

async function writeDeal(sp: DbOrTx, plan: DealRowPlan, actorUserId: string): Promise<"created" | "duplicate"> {
  const contact = await createOrMergeContact(sp, plan.person, { actorUserId });
  if (await heldDeal(sp, contact.contactId, plan.pipeline.id, plan.title)) return "duplicate";
  // The row's company is the opportunity's, whoever the person works for now.
  const companyId = plan.companyName ? await findOrCreateCompany(sp, plan.companyName) : contact.companyId;
  // Opened when the row says, else the day it closed, and quiet.
  const history = plan.stage.id !== plan.openStage.id;
  const dealId = await createDeal(
    sp,
    {
      title: plan.title,
      pipelineId: plan.pipeline.id,
      stageId: plan.openStage.id,
      contactId: contact.contactId,
      companyId: companyId ?? undefined,
      ownerId: plan.ownerId ?? undefined,
      value: plan.value,
      currency: plan.currency,
      expectedClose: plan.expectedClose,
      location: plan.location,
    },
    { actorUserId, source: "csv-import", at: plan.openedAt ?? plan.closedAt, quiet: history },
  );
  await setCustomValues(sp, { entity: "deal", recordId: dealId, values: plan.custom, actorUserId });
  if (history) {
    const moved = await moveDealStage(sp, {
      dealId,
      toStageId: plan.stage.id,
      actorUserId,
      lostReason: plan.lostReason,
      reason: "Imported from a CSV",
      // Nothing reacts to it, and it is dated the day it closed.
      quiet: true,
      at: plan.closedAt,
    });
    if (!moved.ok) throw new DealError(moved.error);
  }
  await enforceRequired(sp, "deal", dealId);
  return "created";
}

async function commitDealImport(
  tx: DbOrTx,
  rows: readonly string[][],
  columns: readonly (DealCsvField | CustomColumn)[],
  actorUserId: string,
  valueMap: DealValueMap = {},
): Promise<RecordImportTally> {
  const ctx = await dealImportContext(tx, valueMap);
  const now = new Date();
  return importRecordRows<DealRowPlan>(
    tx,
    rows,
    ctx.nouns,
    async (row) => {
      const checked = planDealRow(ctx, row, columns, now);
      const name = cellOf(row, columns, "title", 120) || row.join(" ").slice(0, 60);
      return "problem" in checked ? { problem: checked.problem, name } : { plan: checked.plan, name };
    },
    (sp, plan) => writeDeal(sp, plan, actorUserId),
    refusal,
  );
}

/** The guess, the opportunities' own fields by name, and what the caller said (`importColumns`). */
export async function dealColumns(db: DbOrTx, headers: readonly string[], mapping?: Readonly<Record<string, string>> | readonly string[]) {
  const fields = await activeCustomFields(db, "deal");
  return importColumns(headers, mapCustomHeaders(headers, guessDealMapping(headers), fields), mapping, DEAL_CSV_FIELDS, fields);
}

/** Every row is written by `actorUserId`. */
export async function importDealsCsv(
  tx: DbOrTx,
  text: string,
  actorUserId: string,
  opts: { mapping?: Readonly<Record<string, string>> | readonly string[]; values?: DealValueMap } = {},
): Promise<RecordImportTally> {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new CsvImportError("The CSV needs a header row and at least one data row.");
  return commitDealImport(tx, rows.slice(1), await dealColumns(tx, rows[0]!, opts.mapping), actorUserId, opts.values);
}
