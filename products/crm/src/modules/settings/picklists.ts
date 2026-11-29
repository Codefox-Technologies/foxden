import { and, eq, isNotNull, ne, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { appSettings, companies, contacts, dashboards, leads, picklistOptions } from "@/db/schema";
import { toSlug } from "@/common/slug";
import { TONES, type Tone } from "@/common/tones";
import { writeAudit } from "@/modules/activities/service";
import {
  COMPANY_SIZE_LABELS,
  LEAD_SOURCE_LABELS,
  humanizeOption,
  type PicklistLook,
  type PicklistLooks,
  type PicklistName,
} from "@/modules/leads/constants";
import { leadSourceKey } from "@/modules/leads/repository";
import { getSettings, optionSlug, setSetting, SettingsError, type Settings } from "./registry";

/**
 * Picklists as rows (runtime configurability; Corwin, Twenty gives every
 * picklist labels, colours, order and a default).
 *
 * The settings `lead_sources` and `company_sizes` stay the ordered list of
 * ACTIVE values: every form, refusal and report already reads them, and
 * `set_setting` keeps working. A `picklist_options` row holds what a slug
 * cannot: the label people read, a colour, whether it is the default, and when
 * it was archived. A value with no row reads as it always did. Every change
 * that moves a value in or out of the list, or along it, goes through
 * `setSetting`, so its audit row and its refusals (at least one option, thirty
 * at most) stay the registry's.
 */
const PICKLIST_NAMES = ["lead_source", "company_size"] as const satisfies readonly PicklistName[];

const isPicklistName = (value: string): value is PicklistName =>
  (PICKLIST_NAMES as readonly string[]).includes(value);

const isTone = (value: unknown): value is Tone => (TONES as readonly unknown[]).includes(value);

/** Where each list's records keep it: every column the field catalogue names for that list. */
const HOLDERS = {
  lead_source: [
    { records: "leads", entity: "lead", table: leads, column: leads.leadSource, id: leads.id, set: (v: string) => ({ leadSource: v }) },
    { records: "contacts", entity: "contact", table: contacts, column: contacts.leadSource, id: contacts.id, set: (v: string) => ({ leadSource: v }) },
  ],
  company_size: [
    { records: "leads", entity: "lead", table: leads, column: leads.companySize, id: leads.id, set: (v: string) => ({ companySize: v }) },
    { records: "contacts", entity: "contact", table: contacts, column: contacts.companySize, id: contacts.id, set: (v: string) => ({ companySize: v }) },
    { records: "companies", entity: "company", table: companies, column: companies.companySize, id: companies.id, set: (v: string) => ({ companySize: v }) },
  ],
} as const;

const SETTING = { lead_source: "lead_sources", company_size: "company_sizes" } as const;
const NOUN = { lead_source: "lead source", company_size: "company size" } as const;
const SHIPPED = { lead_source: LEAD_SOURCE_LABELS, company_size: COMPANY_SIZE_LABELS } as const;

const activeOf = (settings: Settings, list: PicklistName) =>
  list === "lead_source" ? settings.leadSources : settings.companySizes;

/** How many records of each kind hold a value: { leads: 3, contacts: 1 }. */
export type Held = Partial<Record<"leads" | "contacts" | "companies", number>>;

export interface PicklistOption {
  /** The stored slug. It never changes: records, filters and reports key on it. */
  value: string;
  /** The row's label, else the catalogue's, else the value tidied. */
  label: string;
  tone: Tone | null;
  /** 1-based place on the list; null once archived. */
  position: number | null;
  isDefault: boolean;
  archived: boolean;
  /** A company size band's lowest headcount, its "From (employees)" (PLAT-16); null when it has none, and on a lead source. */
  minHeadcount: number | null;
  held: Held;
  total: number;
}

export interface Picklist {
  list: PicklistName;
  /** The active options in order, then the archived ones. */
  options: PicklistOption[];
  /** Values records hold that are neither on the list nor archived, as each was typed. */
  offList: Array<{ value: string; spellings: string[]; held: Held; total: number }>;
}

/** Every row, for a screen to thread to each place a value is shown. One query. */
export async function picklistLooks(db: DbOrTx): Promise<PicklistLooks> {
  const rows = await db.select().from(picklistOptions);
  const looks: Record<PicklistName, Record<string, PicklistLook>> = { lead_source: {}, company_size: {} };
  for (const row of rows) {
    if (!isPicklistName(row.list)) continue;
    looks[row.list][row.value] = { label: row.label, tone: isTone(row.color) ? row.color : null, isDefault: row.isDefault };
  }
  return looks;
}

/**
 * Each picklist as Settings → Picklists and `list_picklists` show it: the
 * active options in order, the archived ones after, and how many records hold
 * each. Records are counted by slug, however the value was typed on them
 * ("Trade Show" is trade_show), the rule `leadSourceKey` holds a report to.
 */
export async function listPicklists(db: DbOrTx, only?: PicklistName): Promise<Picklist[]> {
  const [settings, rows] = await Promise.all([getSettings(db), db.select().from(picklistOptions)]);
  const out: Picklist[] = [];
  for (const list of only ? [only] : PICKLIST_NAMES) {
    const held = new Map<string, { held: Held; total: number; spellings: Set<string> }>();
    for (const holder of HOLDERS[list]) {
      const counted = await db
        .select({ value: holder.column, n: sql<number>`count(*)::int` })
        .from(holder.table)
        .where(isNotNull(holder.column))
        .groupBy(holder.column);
      for (const { value, n } of counted) {
        const key = optionSlug(value ?? "");
        if (!key) continue;
        const entry = held.get(key) ?? { held: {}, total: 0, spellings: new Set<string>() };
        entry.held[holder.records] = (entry.held[holder.records] ?? 0) + n;
        entry.total += n;
        entry.spellings.add(value!);
        held.set(key, entry);
      }
    }
    const own = new Map(rows.filter((r) => r.list === list).map((r) => [r.value, r]));
    const active = activeOf(settings, list);
    const option = (value: string, position: number | null): PicklistOption => {
      const row = own.get(value);
      const count = held.get(value);
      return {
        value,
        label: row?.label ?? SHIPPED[list].get(value) ?? humanizeOption(value),
        tone: isTone(row?.color) ? row.color : null,
        position,
        isDefault: position !== null && !!row?.isDefault,
        archived: position === null,
        minHeadcount: list === "company_size" ? (row?.minHeadcount ?? null) : null,
        held: count?.held ?? {},
        total: count?.total ?? 0,
      };
    };
    const archived = [...own.values()]
      .filter((r) => r.archivedAt && !active.includes(r.value))
      .map((r) => option(r.value, null))
      .sort((a, b) => a.label.localeCompare(b.label));
    const listed = new Set([...active, ...archived.map((o) => o.value)]);
    out.push({
      list,
      options: [...active.map((value, i) => option(value, i + 1)), ...archived],
      offList: [...held]
        .filter(([value]) => !listed.has(value))
        .map(([value, c]) => ({ value, spellings: [...c.spellings], held: c.held, total: c.total }))
        .sort((a, b) => b.total - a.total || a.value.localeCompare(b.value)),
    });
  }
  return out;
}

export interface PicklistChange {
  list: PicklistName;
  value: string;
  /** Put a new value on the list. Without it, a value the list has never had is refused, so a typo is not an option. */
  add?: boolean;
  label?: string;
  tone?: Tone;
  /** Move it to just after this value; null moves it first. Also where an add or a restore lands (default: the end). */
  after?: string | null;
  /** true archives it (off the list, kept on records); false restores it. */
  archived?: boolean;
  /** true makes it the one the New Lead form starts on; false clears that. */
  isDefault?: boolean;
  /** A company size band's lowest headcount (PLAT-16): a whole number from 1, or null for none. */
  minHeadcount?: number | null;
}

/** The most a band can start from: past ten million employees is a typo. */
const MAX_HEADCOUNT = 10_000_000;

const quoted = (value: string) => `“${value}”`;

/** `value` put back into `active` just after `after` (null: first; undefined: the end). */
function placed(active: readonly string[], value: string, after: string | null | undefined, noun: string): string[] {
  const rest = active.filter((v) => v !== value);
  if (after === undefined) return [...rest, value];
  if (after === null) return [value, ...rest];
  const at = rest.indexOf(after);
  if (at < 0 || after === value) throw new SettingsError(`${quoted(after)} is not another ${noun} on the list to put ${quoted(value)} after.`);
  return [...rest.slice(0, at + 1), value, ...rest.slice(at + 1)];
}

/**
 * One option's change, in the caller's transaction: add, restore, move,
 * archive, label, colour and default, in that order, refused in a sentence
 * when it cannot be made. Admin-gated at every call site, as `setSetting` is.
 */
export async function changePicklistOption(tx: DbOrTx, actorUserId: string, input: PicklistChange): Promise<Picklist> {
  const { list } = input;
  // A server action's bound list arrives from the browser, so it is checked here, once for every caller.
  if (!isPicklistName(list)) throw new SettingsError(`The picklists are ${PICKLIST_NAMES.join(" and ")}.`);
  const noun = NOUN[list];
  // A new value is made from what was typed the way the editor previews it ("Événement" → evenement).
  const value = input.add ? toSlug(input.value) : input.value.trim();
  if (!value) throw new SettingsError(`Name the ${noun}.`);
  if (value.length > 40) throw new SettingsError(`${quoted(value)} is too long for a ${noun}: keep it under 40 characters.`);
  const before = activeOf(await getSettings(tx), list);
  const [row] = await tx
    .select()
    .from(picklistOptions)
    .where(and(eq(picklistOptions.list, list), eq(picklistOptions.value, value)))
    .limit(1);
  const isActive = before.includes(value);
  let active: string[] = before;

  if (input.add) {
    if (isActive) throw new SettingsError(`${quoted(value)} is already a ${noun}.`);
    if (row?.archivedAt) throw new SettingsError(`${quoted(value)} is an archived ${noun}: restore it instead.`);
    active = placed(active, value, input.after, noun);
  } else if (input.archived === false) {
    if (isActive) throw new SettingsError(`${quoted(value)} is not archived.`);
    if (!row?.archivedAt) throw new SettingsError(`${quoted(value)} is not an archived ${noun}: add it instead.`);
    active = placed(active, value, input.after, noun);
  } else if (!isActive && !row?.archivedAt) {
    throw new SettingsError(`${quoted(value)} is not a ${noun} on this list. Send add: true to add it.`);
  } else if (input.after !== undefined) {
    if (!isActive) throw new SettingsError(`${quoted(value)} is archived: restore it before moving it.`);
    active = placed(active, value, input.after, noun);
  }

  const archiving = input.archived === true;
  if (archiving) {
    if (!isActive) throw new SettingsError(`${quoted(value)} is already archived.`);
    active = active.filter((v) => v !== value);
  }
  if (input.isDefault && !active.includes(value)) {
    throw new SettingsError(`Only a ${noun} on the list can be the default; ${quoted(value)} is archived.`);
  }
  const label = input.label?.trim();
  if (input.label !== undefined && (!label || label.length > 60)) {
    throw new SettingsError(`A ${noun}'s label is 1 to 60 characters.`);
  }
  // Two options under one name cannot be told apart on a form, a filter or a
  // report, archived ones included since records still hold them (QA).
  const shownLabel = label ?? (input.add ? (SHIPPED[list].get(value) ?? humanizeOption(value)) : undefined);
  if (shownLabel !== undefined) {
    const same = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();
    const [view] = await listPicklists(tx, list);
    const taken = view!.options.find((o) => o.value !== value && same(o.label) === same(shownLabel));
    if (taken) {
      throw new SettingsError(`${quoted(taken.label)} is already the name of the ${noun} ${quoted(taken.value)}${taken.archived ? " (archived)" : ""}: pick another name.`);
    }
  }
  if (input.tone !== undefined && !isTone(input.tone)) {
    throw new SettingsError(`The colour is one of ${TONES.join(", ")}.`);
  }
  const headcount = input.minHeadcount;
  if (headcount !== undefined) {
    if (list !== "company_size") throw new SettingsError("Only a company size has a headcount.");
    if (headcount !== null && (!Number.isInteger(headcount) || headcount < 1 || headcount > MAX_HEADCOUNT)) {
      throw new SettingsError(`A band starts from a whole number of employees, from 1 to ${MAX_HEADCOUNT.toLocaleString("en-GB")}.`);
    }
  }

  // A list never saved reads as the default, and saving it is what holds imports
  // and agents to it; the first change made here saves it, as Options' Save did.
  const [stored] = await tx
    .select({ key: appSettings.key })
    .from(appSettings)
    .where(eq(appSettings.key, SETTING[list]))
    .limit(1);
  if (!stored || active.join(",") !== before.join(",")) await setSetting(tx, SETTING[list], active.join(","), actorUserId);

  if (input.add || input.archived !== undefined || label !== undefined || input.tone !== undefined || input.isDefault !== undefined || headcount !== undefined) {
    const isDefault = archiving ? false : (input.isDefault ?? row?.isDefault ?? false);
    if (isDefault) {
      await tx
        .update(picklistOptions)
        .set({ isDefault: false, updatedAt: new Date() })
        .where(and(eq(picklistOptions.list, list), eq(picklistOptions.isDefault, true), ne(picklistOptions.value, value)));
    }
    const next = {
      label: label ?? row?.label ?? null,
      color: input.tone ?? row?.color ?? null,
      isDefault,
      archivedAt: archiving ? new Date() : input.archived === false || input.add || isActive ? null : (row?.archivedAt ?? null),
      minHeadcount: headcount !== undefined ? headcount : (row?.minHeadcount ?? null),
      updatedAt: new Date(),
    };
    await tx
      .insert(picklistOptions)
      .values({ list, value, ...next })
      .onConflictDoUpdate({ target: [picklistOptions.list, picklistOptions.value], set: next });
  }

  await writeAudit(tx, {
    actorUserId,
    action: "picklist.option_changed",
    entityType: "picklist_option",
    entityId: `${list}:${value}`,
    before: {
      position: isActive ? before.indexOf(value) + 1 : null,
      label: row?.label ?? null,
      color: row?.color ?? null,
      isDefault: row?.isDefault ?? false,
      ...(headcount !== undefined ? { minHeadcount: row?.minHeadcount ?? null } : {}),
    },
    after: { ...input, position: active.includes(value) ? active.indexOf(value) + 1 : null },
  });
  const [view] = await listPicklists(tx, list);
  return view!;
}

/**
 * The company size bands a headcount maps onto (PLAT-16): the active ones with
 * a "From (employees)", lowest first. An enrichment or a capture reads them.
 */
export async function companySizeBands(db: DbOrTx): Promise<HeadcountBand[]> {
  const [settings, rows] = await Promise.all([
    getSettings(db),
    db.select({ value: picklistOptions.value, minHeadcount: picklistOptions.minHeadcount }).from(picklistOptions).where(eq(picklistOptions.list, "company_size")),
  ]);
  return rows
    .filter((r): r is HeadcountBand => r.minHeadcount !== null && settings.companySizes.includes(r.value))
    .sort((a, b) => a.minHeadcount - b.minHeadcount);
}

/** A band and the headcount it starts from. */
export interface HeadcountBand {
  value: string;
  minHeadcount: number;
}

/** The report field each list's values are filtered by, on every record type that has it. */
const FILTER_FIELD = { lead_source: "leadSource", company_size: "companySize" } as const;

/**
 * A stored widget with each of its query's filters on `field` naming `from`
 * (however it was typed) naming `into` instead; the same object when none does.
 */
function mergedWidget(widget: unknown, field: string, from: string, into: string): unknown {
  const query = (widget as { config?: { query?: { filters?: unknown } } } | null)?.config?.query;
  if (!query || !Array.isArray(query.filters)) return widget;
  const swap = (value: unknown) => (typeof value === "string" && optionSlug(value) === from ? into : value);
  let changed = false;
  const filters = query.filters.map((filter: { field?: unknown; value?: unknown }) => {
    if (filter?.field !== field || !("value" in filter)) return filter;
    const value = Array.isArray(filter.value) ? [...new Set(filter.value.map(swap))] : swap(filter.value);
    if (JSON.stringify(value) === JSON.stringify(filter.value)) return filter;
    changed = true;
    return { ...filter, value };
  });
  if (!changed) return widget;
  const w = widget as { config: { query: object } };
  return { ...w, config: { ...w.config, query: { ...w.config.query, filters } } };
}

/**
 * Merge `from` into `into`: every record holding `from`, however it was typed,
 * now holds `into`, each with an audit row of its own; then `from` is archived,
 * an off-list value too, so the list keeps where it went (a default passes to `into`). `from` may be on the list, archived, or only on
 * records. Refused into an archived value, into itself, or when nothing holds
 * and nothing lists `from`. Admins only, at every call site.
 */
export async function mergePicklistOption(
  tx: DbOrTx,
  actorUserId: string,
  input: { list: PicklistName; from: string; into: string },
): Promise<{ moved: Held; dashboards: number; archived: boolean; picklist: Picklist }> {
  const { list } = input;
  if (!isPicklistName(list)) throw new SettingsError(`The picklists are ${PICKLIST_NAMES.join(" and ")}.`);
  const noun = NOUN[list];
  const from = optionSlug(input.from);
  const into = input.into.trim();
  const active = activeOf(await getSettings(tx), list);
  if (!from || from === optionSlug(into)) throw new SettingsError(`Pick another ${noun} to merge ${quoted(input.from)} into.`);
  if (!active.includes(into)) {
    throw new SettingsError(`${quoted(into)} is not a ${noun} on the list; merge only into an active one (restore it first if it is archived).`);
  }
  const [row] = await tx
    .select()
    .from(picklistOptions)
    .where(and(eq(picklistOptions.list, list), eq(picklistOptions.value, from)))
    .limit(1);

  const moved: Held = {};
  for (const holder of HOLDERS[list]) {
    const ids = await tx
      .update(holder.table)
      // The tables are a union here, which drizzle's `set` cannot type; each
      // `set` names its own table's column, as HOLDERS pairs them.
      .set(holder.set(into) as never)
      .where(sql`${leadSourceKey(holder.column)} = ${from}`)
      .returning({ id: holder.id });
    for (const { id } of ids) {
      await writeAudit(tx, {
        actorUserId,
        action: `${holder.entity}.${list}_merged`,
        entityType: holder.entity,
        entityId: id,
        before: { [list]: from },
        after: { [list]: into },
      });
    }
    if (ids.length) moved[holder.records] = ids.length;
  }

  // A dashboard whose saved filter names the merged lead source follows its
  // records (Corwin), so it keeps showing them. The version moves on, so
  // an editor still open on the old filter is refused rather than writing it back.
  const filterMoved = list !== "lead_source" ? [] : await tx
    .update(dashboards)
    .set({
      filters: sql`jsonb_set(${dashboards.filters}, '{leadSource}', to_jsonb(${into}::text))`,
      version: sql`${dashboards.version} + 1`,
      updatedAt: new Date(),
    })
    .where(sql`${leadSourceKey(sql`${dashboards.filters}->>'leadSource'`)} = ${from}`)
    .returning({ id: dashboards.id });
  for (const { id } of filterMoved) {
    await writeAudit(tx, {
      actorUserId,
      action: "dashboard.filter_merged",
      entityType: "dashboard",
      entityId: id,
      before: { leadSource: from },
      after: { leadSource: into },
    });
  }

  // So does a widget whose own filter names it (QA): "Referral leads"
  // went to zero the moment referral was merged into another source.
  const widgetsMoved: string[] = [];
  const field = FILTER_FIELD[list];
  const holders = await tx
    .select({ id: dashboards.id, widgets: dashboards.widgets })
    .from(dashboards)
    .where(sql`${dashboards.widgets}::text LIKE ${`%"${field}"%`}`);
  for (const dashboard of holders) {
    const widgets = dashboard.widgets.map((widget) => mergedWidget(widget, field, from, into));
    if (widgets.every((w, i) => w === dashboard.widgets[i])) continue;
    await tx
      .update(dashboards)
      .set({ widgets, version: sql`${dashboards.version} + 1`, updatedAt: new Date() })
      .where(eq(dashboards.id, dashboard.id));
    await writeAudit(tx, {
      actorUserId,
      action: "dashboard.filter_merged",
      entityType: "dashboard",
      entityId: dashboard.id,
      before: { [field]: from, widgets: true },
      after: { [field]: into, widgets: true },
    });
    widgetsMoved.push(dashboard.id);
  }
  const dashboardsMoved = new Set([...filterMoved.map((d) => d.id), ...widgetsMoved]).size;

  const wasActive = active.includes(from);
  if (!wasActive && !row && Object.keys(moved).length === 0 && dashboardsMoved === 0) {
    throw new SettingsError(`Nothing holds ${quoted(input.from)} and it is not a ${noun} on the list.`);
  }
  if (wasActive) await setSetting(tx, SETTING[list], active.filter((v) => v !== from).join(","), actorUserId);
  // Archived even when it was only on records, so the list says where it went.
  await tx
    .insert(picklistOptions)
    .values({ list, value: from, archivedAt: new Date() })
    .onConflictDoUpdate({
      target: [picklistOptions.list, picklistOptions.value],
      set: { archivedAt: row?.archivedAt ?? new Date(), isDefault: false, updatedAt: new Date() },
    });
  // A default passes to where its records went, once `from` has given it up:
  // the partial unique index refuses two at once.
  if (row?.isDefault) {
    await tx
      .insert(picklistOptions)
      .values({ list, value: into, isDefault: true })
      .onConflictDoUpdate({ target: [picklistOptions.list, picklistOptions.value], set: { isDefault: true, updatedAt: new Date() } });
  }

  await writeAudit(tx, {
    actorUserId,
    action: "picklist.option_merged",
    entityType: "picklist_option",
    entityId: `${list}:${from}`,
    before: { listed: wasActive },
    after: { into, moved },
  });
  const [picklist] = await listPicklists(tx, list);
  return { moved, dashboards: dashboardsMoved, archived: true, picklist: picklist! };
}
