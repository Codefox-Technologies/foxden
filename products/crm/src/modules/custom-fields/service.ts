import { and, eq, inArray, isNull, or, sql, type AnyColumn } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { companies, contacts, customFieldDefs, deals, leads, partnerLeads, partners } from "@/db/schema";
import { newId } from "@/common/ids";
import { nextFreeSlug, toSlug } from "@/common/slug";
import { TONES, type Tone } from "@/common/tones";
import { writeAudit } from "@/modules/activities/service";
import { OBJECTS, type BuiltinField } from "@/modules/data-model/catalog";
import { rulesFor } from "@/modules/data-model/required-fields";
import { getSettings } from "@/modules/settings/registry";
import {
  CUSTOM_ENTITIES,
  CUSTOM_FIELD_TYPES,
  CustomFieldError,
  ID_PREFIX,
  RECORD_NOUN,
  carriedValues,
  hasOptions,
  LINK_TARGETS,
  isCustomEntity,
  isCustomFieldType,
  isLinkTarget,
  parseCustomValue,
  type CustomEntity,
  type CustomField,
  type CustomFieldType,
  type CustomOption,
  type LinkTarget,
  type LinkedRecord,
  type RelationNames,
} from "./values";

/**
 * Custom fields as rows (runtime configurability; Anselm, Corwin):
 * an admin defines a field on leads, contacts, companies, opportunities, partners or partnership leads, and
 * every record keeps its values in its own `custom_fields` object under the
 * field's key. Nothing here changes the schema: a new field is a row, a value
 * is a key in a jsonb object. Settings → Customize, the record pages and the
 * MCP tools all come through these functions, so they refuse alike.
 *
 * Archive hides a field everywhere a person or a report looks (forms, record
 * pages, lists, CSV, reports) and keeps its values: restore brings them back.
 */

const TABLES = { lead: leads, contact: contacts, company: companies, deal: deals, partner: partners, partner_lead: partnerLeads } as const;
const NOUN: Record<CustomEntity, string> = {
  lead: "leads",
  contact: "contacts",
  company: "companies",
  deal: "opportunities",
  partner: "partners",
  partner_lead: "partnership leads",
};
/** At most this many active fields a record type: a record page is a column of them. */
const MAX_FIELDS = 50;
const MAX_OPTIONS = 100;
const quoted = (value: string) => `“${value}”`;
const isTone = (value: unknown): value is Tone => (TONES as readonly unknown[]).includes(value);

type Row = typeof customFieldDefs.$inferSelect;

function toField(row: Row): CustomField {
  return {
    id: row.id,
    entity: row.entity as CustomEntity,
    key: row.key,
    label: row.label,
    type: row.type as CustomFieldType,
    options: (row.options ?? []).map((o) => ({
      value: o.value,
      label: o.label,
      tone: isTone(o.tone) ? o.tone : null,
      ...(o.archived ? { archived: true } : {}),
    })),
    inList: row.inList,
    position: row.position,
    archived: row.archivedAt !== null,
    ...(row.target && isLinkTarget(row.target) ? { target: row.target } : {}),
  };
}

/** Every field of a record type, or of all four: the active ones in their order, then the archived. */
export async function listCustomFields(db: DbOrTx, entity?: CustomEntity): Promise<CustomField[]> {
  // ponytail: the whole table, filtered and ordered here: at most fifty active
  // fields a record type, so one small read beats a query per caller.
  const rows = await db.select().from(customFieldDefs);
  const fields = rows
    .filter((row) => (entity ? row.entity === entity : isCustomEntity(row.entity)))
    .map(toField)
    .sort((a, b) => a.entity.localeCompare(b.entity) || Number(a.archived) - Number(b.archived) || a.position - b.position);
  // A money field offers the workspace's currencies, its default first (Corwin).
  if (fields.some((f) => f.type === "money")) {
    const { currencies, defaultCurrency } = await getSettings(db);
    const offered = [defaultCurrency, ...currencies.filter((c) => c !== defaultCurrency)];
    for (const f of fields) if (f.type === "money") f.currencies = offered;
  }
  return fields;
}

/** The fields a record type shows: not archived, in order. */
export async function activeCustomFields(db: DbOrTx, entity: CustomEntity): Promise<CustomField[]> {
  return (await listCustomFields(db, entity)).filter((f) => !f.archived);
}

async function fieldRow(tx: DbOrTx, entity: string, key: string): Promise<Row> {
  if (!isCustomEntity(entity)) throw new CustomFieldError(`Custom fields go on ${CUSTOM_ENTITIES.join(", ")}.`);
  const [row] = await tx
    .select()
    .from(customFieldDefs)
    .where(and(eq(customFieldDefs.entity, entity), eq(customFieldDefs.key, key)))
    .limit(1);
  if (!row) throw new CustomFieldError(`${NOUN[entity]} have no custom field ${quoted(key)}; list_fields names them.`);
  return row;
}

/**
 * A label is 1 to 60 characters and names one field: never a built-in field's
 * label on the same record type (a CSV header would not know which it meant),
 * nor another custom field's.
 */
async function checkLabel(tx: DbOrTx, entity: CustomEntity, raw: string, self?: string): Promise<string> {
  const label = raw.trim();
  if (!label || label.length > 60) throw new CustomFieldError("A field's label is 1 to 60 characters.");
  const said = label.toLowerCase();
  const builtin = OBJECTS[entity].fields.find((f) => f.label.toLowerCase() === said);
  if (builtin) throw new CustomFieldError(`${quoted(label)} is already a built-in field on ${NOUN[entity]}; name this one differently.`);
  const others = await listCustomFields(tx, entity);
  if (others.some((f) => f.key !== self && f.label.toLowerCase() === said)) {
    throw new CustomFieldError(`${NOUN[entity]} already have a field called ${quoted(label)}.`);
  }
  return label;
}

/** New options from their labels, each value slugged once ("Trade Show" → trade_show). */
function newOptions(existing: readonly CustomOption[], labels: readonly (string | { label: string; tone?: Tone | null })[]): CustomOption[] {
  const out = [...existing];
  for (const item of labels) {
    const label = (typeof item === "string" ? item : item.label).trim();
    if (!label) continue;
    if (label.length > 60) throw new CustomFieldError(`${quoted(label)} is too long for an option: keep it to 60 characters.`);
    if (out.some((o) => o.label.toLowerCase() === label.toLowerCase())) continue;
    const tone = typeof item === "string" ? null : (item.tone ?? null);
    if (tone !== null && !isTone(tone)) throw new CustomFieldError(`An option's colour is one of ${TONES.join(", ")}.`);
    out.push({ value: nextFreeSlug(toSlug(label), out.map((o) => o.value), "opt"), label, tone });
  }
  if (out.filter((o) => !o.archived).length > MAX_OPTIONS) throw new CustomFieldError(`A field offers at most ${MAX_OPTIONS} options.`);
  return out;
}

interface NewCustomField {
  entity: string;
  label: string;
  type: string;
  /** The key, else one made from the label. Never changes afterwards. */
  key?: string;
  /** A dropdown's options, by label (with a colour, if wanted). */
  options?: Array<string | { label: string; tone?: Tone | null }>;
  inList?: boolean;
  /** A relation's record type: lead, contact, company or deal. Never changes. */
  target?: string;
}

/** Add a field, last on its record type. Admin-gated at every call site. */
export async function createCustomField(tx: DbOrTx, actorUserId: string, input: NewCustomField): Promise<CustomField> {
  const { entity } = input;
  if (!isCustomEntity(entity)) throw new CustomFieldError(`Custom fields go on ${CUSTOM_ENTITIES.join(", ")}.`);
  if (!isCustomFieldType(input.type)) throw new CustomFieldError(`A field's type is one of ${CUSTOM_FIELD_TYPES.join(", ")}.`);
  const target = input.target?.trim() || null;
  if (input.type === "relation" && (!target || !isLinkTarget(target))) {
    throw new CustomFieldError(`A link to a record names what it links to: ${LINK_TARGETS.join(", ")}.`);
  }
  if (input.type !== "relation" && target) throw new CustomFieldError("Only a link to a record has a target.");
  const label = await checkLabel(tx, entity, input.label);
  const all = await listCustomFields(tx, entity);
  if (all.filter((f) => !f.archived).length >= MAX_FIELDS) {
    throw new CustomFieldError(`${NOUN[entity]} have ${MAX_FIELDS} fields already; archive one first.`);
  }
  // Built-in keys are camelCase and custom ones snake_case, so only a one-word
  // key can meet a built-in one ("title", "status"); it is refused, as "id" is,
  // and "source" everywhere, which MCP output rewrites at any depth (lib/arctic-display.ts).
  const reserved = new Set(["id", "source", "status", ...OBJECTS[entity].fields.map((f) => f.key.toLowerCase())]);
  const taken = all.map((f) => f.key);
  let key: string;
  if (input.key !== undefined) {
    key = input.key.trim();
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(key)) {
      throw new CustomFieldError("A key is lower-case letters, digits and underscores, starting with a letter, at most 40 characters.");
    }
    if (reserved.has(key)) throw new CustomFieldError(`${quoted(key)} is a built-in field's key on ${NOUN[entity]}; pick another.`);
    // Archived ones too: their values are still on the records.
    if (taken.includes(key)) throw new CustomFieldError(`${NOUN[entity]} already have a field with the key ${quoted(key)}.`);
  } else {
    const base = toSlug(label);
    key = nextFreeSlug(/^[a-z]/.test(base) ? base : base ? `field_${base}` : "", [...taken, ...reserved], "field");
  }
  const options = hasOptions(input.type) ? newOptions([], input.options ?? []) : [];
  const [row] = await tx
    .insert(customFieldDefs)
    .values({
      id: newId("cf"),
      entity,
      key,
      label,
      type: input.type,
      options,
      inList: input.inList === true,
      position: Math.max(0, ...all.map((f) => f.position)) + 1,
      target,
    })
    .returning();
  await writeAudit(tx, {
    actorUserId,
    action: "custom_field.created",
    entityType: "custom_field",
    entityId: row!.id,
    after: { entity, key, label, type: input.type, options, inList: input.inList === true, ...(target ? { target } : {}) },
  });
  return toField(row!);
}

export interface CustomFieldChange {
  entity: string;
  key: string;
  label?: string;
  /** Move it just after this field's key; null moves it first. */
  after?: string | null;
  inList?: boolean;
  /** true archives it (hidden everywhere, values kept); false restores it. */
  archived?: boolean;
  /** One option of a dropdown: add it, rename it, colour it, move it, archive or restore it. */
  option?: { value?: string; add?: boolean; label?: string; tone?: Tone; after?: string | null; archived?: boolean };
}

/** Rename, move, list, archive or restore a field, or change one of its options. Its key and type never change. */
export async function updateCustomField(tx: DbOrTx, actorUserId: string, input: CustomFieldChange): Promise<CustomField> {
  const row = await fieldRow(tx, input.entity, input.key);
  const entity = row.entity as CustomEntity;
  const before = toField(row);
  const set: Partial<typeof customFieldDefs.$inferInsert> = { updatedAt: new Date() };

  if (input.label !== undefined) set.label = await checkLabel(tx, entity, input.label, row.key);
  if (input.inList !== undefined) set.inList = input.inList;
  if (input.archived === true && before.archived) throw new CustomFieldError(`${quoted(row.label)} is already archived.`);
  if (input.archived === false && !before.archived) throw new CustomFieldError(`${quoted(row.label)} is not archived.`);
  if (input.archived !== undefined) set.archivedAt = input.archived ? new Date() : null;
  // Archived is hidden everywhere, and a required field cannot be hidden (Corwin).
  if (input.archived === true && rulesFor((await getSettings(tx)).requiredFields, entity).has(row.key)) {
    throw new CustomFieldError(`${quoted(row.label)} is required, so it cannot be archived. Make it optional first.`);
  }
  if (input.archived === false && (await activeCustomFields(tx, entity)).length >= MAX_FIELDS) {
    throw new CustomFieldError(`${NOUN[entity]} have ${MAX_FIELDS} fields already; archive one first.`);
  }

  if (input.after !== undefined || input.archived === false) {
    if (before.archived && input.archived !== false) throw new CustomFieldError(`${quoted(row.label)} is archived: restore it before moving it.`);
    // The active fields renumbered 1..n with this one in its new place (a restore lands last by default).
    const order = (await activeCustomFields(tx, entity)).filter((f) => f.key !== row.key).map((f) => f.key);
    let at = order.length;
    if (input.after === null) at = 0;
    else if (input.after !== undefined) {
      const i = order.indexOf(input.after);
      if (i < 0) throw new CustomFieldError(`${quoted(input.after)} is not another active field on ${NOUN[entity]} to put this one after.`);
      at = i + 1;
    }
    order.splice(at, 0, row.key);
    for (const [i, key] of order.entries()) {
      if (key === row.key) set.position = i + 1;
      else await tx.update(customFieldDefs).set({ position: i + 1 }).where(and(eq(customFieldDefs.entity, entity), eq(customFieldDefs.key, key)));
    }
  }

  if (input.option) set.options = changedOptions(before, input.option);

  const [after] = await tx.update(customFieldDefs).set(set).where(eq(customFieldDefs.id, row.id)).returning();
  await writeAudit(tx, {
    actorUserId,
    action: "custom_field.updated",
    entityType: "custom_field",
    entityId: row.id,
    before: { label: before.label, position: before.position, inList: before.inList, archived: before.archived, options: before.options },
    after: { ...input },
  });
  return toField(after!);
}

function changedOptions(field: CustomField, change: NonNullable<CustomFieldChange["option"]>): CustomOption[] {
  if (!hasOptions(field.type)) throw new CustomFieldError(`${quoted(field.label)} is not a dropdown, so it has no options.`);
  if (change.add) {
    if (!change.label?.trim()) throw new CustomFieldError("Name the option.");
    const added = newOptions(field.options, [{ label: change.label, tone: change.tone ?? null }]);
    const made = added.find((o) => !field.options.includes(o));
    if (!made) throw new CustomFieldError(`${quoted(change.label.trim())} is already an option.`);
    return change.after === undefined ? added : moved(added, made.value, change.after);
  }
  const value = change.value ?? "";
  const option = field.options.find((o) => o.value === value);
  if (!option) throw new CustomFieldError(`${quoted(value)} is not one of ${field.label}'s options; send add: true to add one.`);
  let options = field.options.map((o) => {
    if (o.value !== value) return o;
    const label = change.label?.trim();
    if (change.label !== undefined && (!label || label.length > 60)) throw new CustomFieldError("An option's label is 1 to 60 characters.");
    if (change.tone !== undefined && !isTone(change.tone)) throw new CustomFieldError(`An option's colour is one of ${TONES.join(", ")}.`);
    const next: CustomOption = { ...o, ...(label ? { label } : {}), ...(change.tone !== undefined ? { tone: change.tone } : {}) };
    if (change.archived === true) next.archived = true;
    if (change.archived === false) delete next.archived;
    return next;
  });
  if (change.after !== undefined) options = moved(options, value, change.after);
  return options;
}

/** `value` put just after `after` (null: first). */
function moved(options: CustomOption[], value: string, after: string | null): CustomOption[] {
  const rest = options.filter((o) => o.value !== value);
  const self = options.find((o) => o.value === value)!;
  const at = after === null ? 0 : rest.findIndex((o) => o.value === after) + 1;
  if (after !== null && at === 0) throw new CustomFieldError(`${quoted(after)} is not another option to put this one after.`);
  return [...rest.slice(0, at), self, ...rest.slice(at)];
}

/**
 * Write some of a record's custom values, in the caller's transaction: each
 * key checked against its active field and its value against the field's type,
 * every refusal a `CustomFieldError` naming the field, so nothing is written
 * unless all of them fit. A null, "" or [] clears a value. One audit row names
 * the keys that changed, before and after, like any field change.
 */
export async function setCustomValues(
  tx: DbOrTx,
  input: {
    entity: string;
    recordId: string;
    values: Record<string, unknown>;
    actorUserId: string | null;
    /** Write only the keys the record holds nothing in: an import into a record already held, a conversion (Corwin). */
    onlyBlank?: boolean;
  },
): Promise<{ changed: string[] }> {
  const { entity, recordId } = input;
  if (!isCustomEntity(entity)) throw new CustomFieldError(`Custom fields go on ${CUSTOM_ENTITIES.join(", ")}.`);
  const keys = Object.keys(input.values);
  if (keys.length === 0) return { changed: [] };
  const table = TABLES[entity];
  const [record] = await tx
    .select({ values: table.customFields })
    .from(table)
    .where(eq(table.id, recordId))
    .for("update")
    .limit(1);
  if (!record) throw new CustomFieldError(`There is no ${entity} ${quoted(recordId)}.`);
  const fields = new Map((await activeCustomFields(tx, entity)).map((f) => [f.key, f]));
  const current = record.values ?? {};
  const sent = await withLinkedIds(tx, fields, input.values);
  const next: Record<string, unknown> = { ...current };
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const key of keys) {
    const field = fields.get(key);
    if (!field) {
      throw new CustomFieldError(`${NOUN[entity]} have no active custom field ${quoted(key)}; list_fields names the ones they have.`);
    }
    if (input.onlyBlank && current[key] !== undefined && current[key] !== null) continue;
    const value = parseCustomValue(field, sent[key], current[key]);
    if (JSON.stringify(value) === JSON.stringify(current[key] ?? null)) continue;
    before[key] = current[key] ?? null;
    after[key] = value;
    if (value === null) delete next[key];
    else next[key] = value;
  }
  const changed = Object.keys(after);
  if (changed.length === 0) return { changed };
  // ponytail: deals keep their updated_at, so an agent backfilling closed
  // opportunities does not bring them back onto the board's recent closures.
  await tx
    .update(table)
    .set(entity === "deal" ? { customFields: next } : { customFields: next, updatedAt: new Date() })
    .where(eq(table.id, recordId));
  await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: `${entity}.updated`,
    entityType: entity,
    entityId: recordId,
    before: { customFields: before },
    after: { customFields: after },
  });
  return { changed };
}

/**
 * Check values against a record type's active fields without writing them,
 * for a caller that has to refuse before it spends anything: `prospect_import`
 * before the reveal that costs credits (Corwin).
 */
export async function checkCustomValues(db: DbOrTx, entity: CustomEntity, values: Record<string, unknown>): Promise<void> {
  const fields = new Map((await activeCustomFields(db, entity)).map((f) => [f.key, f]));
  for (const key of Object.keys(values)) {
    if (!fields.has(key)) throw new CustomFieldError(`${NOUN[entity]} have no active custom field ${quoted(key)}; list_fields names the ones they have.`);
  }
  const sent = await withLinkedIds(db, fields, values);
  for (const [key, value] of Object.entries(sent)) parseCustomValue(fields.get(key)!, value);
}

/**
 * A lead becomes an opportunity, and its person a contact (Corwin): its
 * custom values fill the opportunity's and the contact's blanks by the rule in
 * `carriedValues` (same key, same type, a value the target accepts; a copy, so
 * the lead keeps them all). Each record written gets its own history row.
 * `qualifyLead` and `addDealContact` call it, the two ways a lead converts.
 */
export async function carryLeadCustomValues(
  tx: DbOrTx,
  input: { leadId: string; dealId: string; contactId: string; actorUserId: string | null },
): Promise<void> {
  const [lead] = await tx.select({ values: leads.customFields }).from(leads).where(eq(leads.id, input.leadId)).limit(1);
  if (!lead || Object.keys(lead.values ?? {}).length === 0) return;
  const all = await listCustomFields(tx);
  const of = (entity: CustomEntity) => all.filter((f) => f.entity === entity && !f.archived);
  for (const [entity, recordId] of [["deal", input.dealId], ["contact", input.contactId]] as const) {
    const table = TABLES[entity];
    const [record] = await tx.select({ values: table.customFields }).from(table).where(eq(table.id, recordId)).limit(1);
    if (!record) continue;
    const values = carriedValues(of("lead"), lead.values, of(entity), record.values);
    await setCustomValues(tx, { entity, recordId, values, actorUserId: input.actorUserId, onlyBlank: true });
  }
}

/** Group by it, filter by it; filter only; range and bucket by it; sum and average it. */
const REPORT: Record<CustomFieldType, BuiltinField["report"]> = {
  // Summed and averaged per currency, never across two (Corwin).
  money: { measure: true, filter: true },
  // Filtered by the linked record's id ("is this record").
  relation: { filter: true },
  select: { group: true, filter: true },
  checkbox: { group: true, filter: true },
  text: { group: true, filter: true },
  date: { date: true, filter: true },
  number: { measure: true, filter: true },
  textarea: { filter: true },
  url: { filter: true },
  email: { filter: true },
  phone: { filter: true },
  // Grouped by each value it holds, a record counting once in each (Corwin); no single comparison to filter by.
  multiselect: { group: true },
};

/**
 * The active custom fields as the report engine and the dashboard builder take
 * a field: the key is bound as a parameter into a constant expression over the
 * record's `custom_fields`, never spliced into the SQL. A dropdown's options
 * are its closed values, archived ones too, since records still hold them.
 */
export function customReportFields(fields: readonly CustomField[]): BuiltinField[] {
  return fields
    .filter((f) => !f.archived && REPORT[f.type])
    .map((f) => {
      const column = TABLES[f.entity].customFields;
      const base = { key: f.key, label: f.label, report: REPORT[f.type] };
      switch (f.type) {
        case "select":
          return {
            ...base,
            type: "select" as const,
            column: sql`(${column} ->> ${f.key})`,
            closed: f.options.map((o) => o.value),
            labels: Object.fromEntries(f.options.map((o) => [o.value, o.label])),
          };
        case "multiselect":
          // The stored array itself: the engine reads one row per value it holds (`aggregate.ts`, heldValues).
          return {
            ...base,
            type: "multiselect" as const,
            column: sql`(${column} -> ${f.key})`,
            closed: f.options.map((o) => o.value),
            labels: Object.fromEntries(f.options.map((o) => [o.value, o.label])),
          };
        case "checkbox":
          return { ...base, type: "checkbox" as const, column: sql`(${column} -> ${f.key})::boolean` };
        case "date":
          return { ...base, type: "date" as const, column: sql`(${column} ->> ${f.key})::date` };
        case "number":
          return { ...base, type: "number" as const, column: sql`(${column} ->> ${f.key})::numeric` };
        case "money":
          // The amount in cents, with the currency beside it for the engine to keep currencies apart.
          return {
            ...base,
            type: "money" as const,
            column: sql`(${column} -> ${f.key} ->> 'amountCentimes')::numeric`,
            currency: sql`(${column} -> ${f.key} ->> 'currency')`,
          };
        case "relation":
          return { ...base, type: "relation" as const, column: sql`(${column} ->> ${f.key})` };
        default:
          return { ...base, type: "text" as const, column: sql`(${column} ->> ${f.key})` };
      }
    });
}

const PAGE: Record<CustomEntity, string> = {
  lead: "/leads",
  contact: "/contacts",
  company: "/companies",
  deal: "/deals",
  partner: "/partners",
  partner_lead: "/partner-leads",
};
/** A person's name as the lists show it: first and last, else the email. */
const PERSON = sql<string>`coalesce(nullif(btrim(${contacts.firstName} || ' ' || ${contacts.lastName}), ''), ${contacts.email}, 'Unnamed')`;

/**
 * Records of one type a relation can link to, by id or by name, with their
 * names: a company or an opportunity by its name or title, a person (a lead's
 * or a contact) by full name or email, in any case. An archived contact is
 * never one: it reads as nothing, as a deleted record does.
 */
async function linkable(db: DbOrTx, target: CustomEntity, match: { ids: string[] } | { name: string }): Promise<Array<{ id: string; name: string }>> {
  if ("ids" in match && match.ids.length === 0) return [];
  const said = "name" in match ? match.name.trim().toLowerCase() : "";
  const person = (id: AnyColumn) =>
    "ids" in match ? inArray(id, match.ids) : or(sql`lower(${PERSON}) = ${said}`, sql`lower(${contacts.email}) = ${said}`)!;
  const cap = "ids" in match ? match.ids.length : 2;
  switch (target) {
    case "company":
      return db
        .select({ id: companies.id, name: companies.name })
        .from(companies)
        .where("ids" in match ? inArray(companies.id, match.ids) : sql`lower(${companies.name}) = ${said}`)
        .limit(cap);
    case "deal":
      return db
        .select({ id: deals.id, name: deals.title })
        .from(deals)
        .where("ids" in match ? inArray(deals.id, match.ids) : sql`lower(${deals.title}) = ${said}`)
        .limit(cap);
    case "contact":
      return db
        .select({ id: contacts.id, name: PERSON })
        .from(contacts)
        .where(and(isNull(contacts.archivedAt), person(contacts.id)))
        .limit(cap);
    case "lead":
      return db
        .select({ id: leads.id, name: PERSON })
        .from(leads)
        .innerJoin(contacts, eq(contacts.id, leads.contactId))
        .where(person(leads.id))
        .limit(cap);
    // Never a link's target (LINK_TARGETS): named here for the "Linked from" list of the record they link to.
    case "partner":
      return db
        .select({ id: partners.id, name: partners.name })
        .from(partners)
        .where("ids" in match ? inArray(partners.id, match.ids) : sql`lower(${partners.name}) = ${said}`)
        .limit(cap);
    case "partner_lead":
      return db
        .select({ id: partnerLeads.id, name: PERSON })
        .from(partnerLeads)
        .innerJoin(contacts, eq(contacts.id, partnerLeads.contactId))
        .where(person(partnerLeads.id))
        .limit(cap);
  }
}

/**
 * `values` with each relation's record found: an id it holds is checked to be
 * there, a name (a CSV cell, an agent) is looked up and must name exactly one
 * record. Everything else passes through for `parseCustomValue`.
 */
async function withLinkedIds(db: DbOrTx, fields: ReadonlyMap<string, CustomField>, values: Record<string, unknown>): Promise<Record<string, unknown>> {
  const out = { ...values };
  for (const [key, raw] of Object.entries(values)) {
    const field = fields.get(key);
    if (field?.type !== "relation" || !field.target || typeof raw !== "string" || !raw.trim()) continue;
    const said = raw.trim();
    const noun = RECORD_NOUN[field.target];
    const byId = said.startsWith(ID_PREFIX[field.target]);
    if (!byId && Object.values(ID_PREFIX).some((prefix) => said.startsWith(prefix) && /^[a-z]+_[0-9a-z]+$/.test(said))) {
      throw new CustomFieldError(`${field.label} links to one ${noun}: ${quoted(said)} is another kind of record.`);
    }
    const found = await linkable(db, field.target, byId ? { ids: [said] } : { name: said });
    if (found.length === 0) {
      throw new CustomFieldError(
        byId ? `${field.label}: there is no ${noun} ${quoted(said)} (or it is archived).` : `${field.label}: no ${noun} is called ${quoted(said)}.`,
      );
    }
    if (found.length > 1) throw new CustomFieldError(`${field.label}: more than one ${noun} is called ${quoted(said)}; send its id.`);
    out[key] = found[0]!.id;
  }
  return out;
}

/**
 * The names of the records `fields`' relations link to across `values` (one
 * object per record shown), each with where it opens: what a list, a card, a
 * record page and a CSV call a linked record. A record deleted or archived is
 * missing, so its link reads as nothing. One query per record type linked.
 */
export async function relationNames(
  db: DbOrTx,
  fields: readonly CustomField[],
  values: readonly (Record<string, unknown> | null | undefined)[],
): Promise<RelationNames> {
  const wanted = new Map<LinkTarget, Set<string>>();
  for (const f of fields) {
    if (f.type !== "relation" || !f.target) continue;
    for (const v of values) {
      const id = v?.[f.key];
      if (typeof id === "string") wanted.set(f.target, (wanted.get(f.target) ?? new Set()).add(id));
    }
  }
  const names = new Map<string, LinkedRecord>();
  await Promise.all(
    [...wanted].map(async ([target, ids]) => {
      for (const row of await linkable(db, target, { ids: [...ids] })) names.set(row.id, { name: row.name, href: `${PAGE[target]}/${row.id}` });
    }),
  );
  return names;
}

/**
 * Records whose relations link to this one (Corwin: the "Linked from"
 * list on a record page's More fields), by field, at most `cap` each.
 */
export async function linkedFrom(db: DbOrTx, entity: CustomEntity, recordId: string, cap = 20) {
  const fields = (await listCustomFields(db)).filter((f) => !f.archived && f.type === "relation" && f.target === entity);
  return Promise.all(
    fields.map(async (field) => {
      const table = TABLES[field.entity];
      const rows = await db.select({ id: table.id }).from(table).where(sql`${table.customFields} ->> ${field.key} = ${recordId}`).limit(cap);
      const named = await linkable(db, field.entity, { ids: rows.map((r) => r.id) });
      return { field, records: named.map((r) => ({ id: r.id, name: r.name, href: `${PAGE[field.entity]}/${r.id}` })) };
    }),
  ).then((all) => all.filter((l) => l.records.length > 0));
}

/**
 * A record deleted, archived or merged away (Corwin): every relation
 * linking to one of `ids` is cleared, or pointed at `to` when the record lives
 * on as another (a company merge). Archived fields too, so a restored field
 * never points at nothing. Each record changed gets its history row, as an
 * edit would. The four services that remove a record call it in their own
 * transaction: deleteLead (the lead and an orphaned person), deleteDeal,
 * archiveContact and mergeCompanies.
 */
export async function relinkRelations(tx: DbOrTx, target: LinkTarget, ids: readonly string[], to: string | null, actorUserId: string | null): Promise<void> {
  if (ids.length === 0) return;
  const fields = (await listCustomFields(tx)).filter((f) => f.type === "relation" && f.target === target);
  for (const field of fields) {
    const table = TABLES[field.entity];
    const held = sql`${table.customFields} ->> ${field.key}`;
    const rows = await tx.select({ id: table.id, was: sql<string>`${held}` }).from(table).where(sql`${held} IN ${[...ids]}`);
    if (rows.length === 0) continue;
    await tx
      .update(table)
      .set({ customFields: to === null ? sql`${table.customFields} - ${field.key}` : sql`jsonb_set(${table.customFields}, ARRAY[${field.key}]::text[], to_jsonb(${to}::text))` })
      .where(inArray(table.id, rows.map((r) => r.id)));
    for (const row of rows) {
      await writeAudit(tx, {
        actorUserId,
        action: `${field.entity}.updated`,
        entityType: field.entity,
        entityId: row.id,
        before: { customFields: { [field.key]: row.was } },
        after: { customFields: { [field.key]: to } },
      });
    }
  }
}
