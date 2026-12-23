import type { FieldDef, FieldTypeKey, Id, ObjectTypeDef } from "./types";

/**
 * What a record type's fields MEAN (`object_type.settings`), and the one place that reads it. Every guess
 * below is only the default for a type nobody has configured. Client-safe: types only, no server imports.
 */
export interface TypeSettings {
  roles?: {
    /** The main status field's key. */
    status?: string;
    /** A date field, tracked against a status (its done or cancelled stages meet it). */
    deadline?: { field?: string; status?: string };
    /** An empty list: none. */
    myWorkPeople?: string[];
  };
  /** The Title and ID columns' names. */
  labels?: { title?: string; number?: string };
  /** The plural noun ("Properties"). */
  plural?: string;
}

/** A property left out stays as it is, `null` puts it back to its default. */
export interface TypeSettingsPatch {
  roles?: { status?: string | null; deadline?: { field?: string | null; status?: string | null }; myWorkPeople?: string[] | null };
  labels?: { title?: string | null; number?: string | null };
  plural?: string | null;
}

const DATE_TYPES = new Set<FieldTypeKey>(["date", "datetime", "date_range"]);
export const isDeadlineType = (f: Pick<FieldDef, "type" | "columnName">) => DATE_TYPES.has(f.type) && !!f.columnName;
export const isMainStatusType = (f: Pick<FieldDef, "type" | "columnName">) => f.type === "status" && !!f.columnName;
export const isMyWorkPersonType = (f: Pick<FieldDef, "type" | "columnName">) => (f.type === "person" ? !!f.columnName : f.type === "people");

const str = (v: unknown, max: number): string | undefined => (typeof v === "string" && v.trim() && v.trim().length <= max ? v.trim() : undefined);
const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : undefined);
const KEY = /^[a-z][a-z0-9_]{0,62}$/;
const keyOf = (v: unknown) => (typeof v === "string" && KEY.test(v) ? v : undefined);

/** `null` when nothing is left. */
function compact<T>(v: T): T | undefined {
  if (Array.isArray(v)) return v;
  const o = obj(v);
  if (!o) return v === undefined || v === null ? undefined : v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(o)) {
    const c = compact(x);
    if (c !== undefined) out[k] = c;
  }
  return Object.keys(out).length ? out as T : undefined;
}

/**
 * Only well-formed, known properties survive, so a hand edit to the column can never break a read. NULL
 * and anything unreadable are `{}`.
 */
export function normaliseTypeSettings(raw: unknown): TypeSettings {
  const s = obj(raw) ?? {};
  const roles = obj(s.roles) ?? {};
  const deadline = obj(roles.deadline) ?? {};
  const labels = obj(s.labels) ?? {};
  const people = Array.isArray(roles.myWorkPeople) ? [...new Set(roles.myWorkPeople.map(keyOf).filter((k): k is string => !!k))] : undefined;
  return compact({
    roles: { status: keyOf(roles.status), deadline: { field: keyOf(deadline.field), status: keyOf(deadline.status) }, myWorkPeople: people },
    labels: { title: str(labels.title, 200), number: str(labels.number, 60) },
    plural: str(s.plural, 200),
  }) ?? {};
}

/** `null` when nothing is left. */
export function applyTypeSettingsPatch(current: TypeSettings, patch: TypeSettingsPatch): TypeSettings | null {
  const pick = <T>(was: T | undefined, next: T | null | undefined): T | undefined => (next === undefined ? was : next === null ? undefined : next);
  const r = patch.roles ?? {};
  const next: TypeSettings = {
    roles: {
      status: pick(current.roles?.status, r.status),
      deadline: {
        field: pick(current.roles?.deadline?.field, r.deadline?.field),
        status: pick(current.roles?.deadline?.status, r.deadline?.status),
      },
      myWorkPeople: pick(current.roles?.myWorkPeople, r.myWorkPeople === undefined || r.myWorkPeople === null ? r.myWorkPeople : [...new Set(r.myWorkPeople)]),
    },
    labels: { title: pick(current.labels?.title, patch.labels?.title), number: pick(current.labels?.number, patch.labels?.number) },
    plural: pick(current.plural, patch.plural),
  };
  const out = normaliseTypeSettings(next);
  return Object.keys(out).length ? out : null;
}

/**
 * Only what differs is named, `null` where `to` leaves it to the default. A word changed alone names no
 * role, so it stays additive.
 */
export function typeSettingsPatchBetween(from: TypeSettings | null | undefined, to: TypeSettings | null | undefined): TypeSettingsPatch | null {
  const a = normaliseTypeSettings(from), b = normaliseTypeSettings(to);
  const same = (x: unknown, y: unknown) => JSON.stringify(x ?? null) === JSON.stringify(y ?? null);
  const roles: NonNullable<TypeSettingsPatch["roles"]> = {};
  if (!same(a.roles?.status, b.roles?.status)) roles.status = b.roles?.status ?? null;
  const deadline: NonNullable<NonNullable<TypeSettingsPatch["roles"]>["deadline"]> = {};
  if (!same(a.roles?.deadline?.field, b.roles?.deadline?.field)) deadline.field = b.roles?.deadline?.field ?? null;
  if (!same(a.roles?.deadline?.status, b.roles?.deadline?.status)) deadline.status = b.roles?.deadline?.status ?? null;
  if (Object.keys(deadline).length) roles.deadline = deadline;
  if (!same(a.roles?.myWorkPeople, b.roles?.myWorkPeople)) roles.myWorkPeople = b.roles?.myWorkPeople ?? null;
  const labels: NonNullable<TypeSettingsPatch["labels"]> = {};
  if (!same(a.labels?.title, b.labels?.title)) labels.title = b.labels?.title ?? null;
  if (!same(a.labels?.number, b.labels?.number)) labels.number = b.labels?.number ?? null;
  const out: TypeSettingsPatch = {
    ...(Object.keys(roles).length ? { roles } : {}),
    ...(Object.keys(labels).length ? { labels } : {}),
    ...(!same(a.plural, b.plural) ? { plural: b.plural ?? null } : {}),
  };
  return Object.keys(out).length ? out : null;
}

const settingsOf = (defs: Pick<ObjectTypeDef, "settings">): TypeSettings => defs.settings ?? {};

export interface FieldRoles {
  status: FieldDef | null;
  /** And the status whose done or cancelled stages meet it. */
  deadline: { field: FieldDef | null; status: FieldDef | null };
  myWorkPeople: FieldDef[];
  /** Which roles a person chose (the rest are the defaults). */
  chosen: { status: boolean; deadline: boolean; deadlineStatus: boolean; myWorkPeople: boolean };
}

/** The first date field named due or deadline, else the first date field. */
function guessDeadline(dated: FieldDef[]): FieldDef | null {
  return dated.find((f) => /due|deadline/i.test(f.key) || /due|deadline/i.test(f.name)) ?? dated[0] ?? null;
}

/**
 * `hidden`: fields a field rule hides from the reader. A chosen role whose field they can't see is none
 * for them, never a different field in its place; one whose field is archived or gone falls back to the
 * default.
 */
export function rolesOf(defs: Pick<ObjectTypeDef, "fields" | "settings">, hidden?: { has(id: Id): boolean; readonly size: number }): FieldRoles {
  const s = settingsOf(defs).roles ?? {};
  const live = defs.fields.filter((f) => !f.archivedAt);
  const seen = hidden?.size ? live.filter((f) => !hidden.has(f.id)) : live;
  const chosenField = (key: string | undefined, fits: (f: FieldDef) => boolean): FieldDef | null | undefined => {
    if (!key) return undefined;
    const f = live.find((x) => x.key === key && fits(x));
    if (!f) return undefined;
    return hidden?.has(f.id) ? null : f;
  };

  const pickedStatus = chosenField(s.status, isMainStatusType);
  const status = pickedStatus !== undefined ? pickedStatus : seen.find(isMainStatusType) ?? null;
  const pickedDeadline = chosenField(s.deadline?.field, isDeadlineType);
  const deadline = pickedDeadline !== undefined ? pickedDeadline : guessDeadline(seen.filter(isDeadlineType));
  const pickedDeadlineStatus = chosenField(s.deadline?.status, isMainStatusType);
  const deadlineStatus = pickedDeadlineStatus !== undefined ? pickedDeadlineStatus : status;

  let people = seen.filter(isMyWorkPersonType);
  let peopleChosen = false;
  if (s.myWorkPeople) {
    const known = s.myWorkPeople.map((k) => live.find((f) => f.key === k && isMyWorkPersonType(f))).filter((f): f is FieldDef => !!f);
    // An empty list is a choice (nobody); a list whose fields have all gone is not.
    if (known.length || !s.myWorkPeople.length) {
      people = known.filter((f) => !hidden?.has(f.id)).sort((a, b) => live.indexOf(a) - live.indexOf(b));
      peopleChosen = true;
    }
  }
  return {
    status, deadline: { field: deadline, status: deadlineStatus }, myWorkPeople: people,
    chosen: { status: pickedStatus !== undefined, deadline: pickedDeadline !== undefined, deadlineStatus: pickedDeadlineStatus !== undefined, myWorkPeople: peopleChosen },
  };
}

export const DEFAULT_TITLE_LABEL = "Title";
export const DEFAULT_NUMBER_LABEL = "ID";

export function attrLabels(defs: Pick<ObjectTypeDef, "settings">): { title: string; number: string } {
  const l = settingsOf(defs).labels ?? {};
  return { title: l.title ?? DEFAULT_TITLE_LABEL, number: l.number ?? DEFAULT_NUMBER_LABEL };
}

/** The noun itself when it ends in "s", else the noun and "s". */
export const defaultPlural = (one: string) => (/s$/i.test(one) ? one : `${one}s`);

export function nounsOf(defs: Pick<ObjectTypeDef, "name" | "settings">): { one: string; many: string } {
  return { one: defs.name, many: settingsOf(defs).plural ?? defaultPlural(defs.name) };
}

/**
 * `options.notifyOnAssign`; a field made before it existed tells only a participant field's holders. A new
 * field is made with it on.
 */
export function notifiesOnAssign(f: { type: string; options: Pick<FieldDef["options"], "notifyOnAssign" | "participant"> }): boolean {
  if (f.type !== "person" && f.type !== "people") return false;
  return f.options.notifyOnAssign ?? !!f.options.participant;
}
