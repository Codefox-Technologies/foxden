import type { Condition, Operand, SortSpec } from "../query/ast";
import type { FieldDef, ObjectTypeDef } from "../types";
import { rolesOf } from "../roles";

/** Client-safe: types only. `columns` holds field keys and attributes, in display order. */
export type ViewKind = "table" | "kanban" | "calendar" | "timeline" | "chart" | "form" | "workload" | "dispatch" | "gallery";
export const VIEW_KINDS: readonly ViewKind[] = ["table", "kanban", "calendar", "timeline", "chart", "form", "workload", "dispatch", "gallery"];
export const VIEW_KIND_MESSAGE = "A view is a table, kanban, calendar, timeline, chart, form, workload, dispatch board or gallery.";

/** The first image in a files field, as a server-made thumbnail. */
export type CoverFit = "crop" | "fit";
export type CardSize = "s" | "m" | "l";
export interface GallerySettings { coverField: string | null; size: CardSize; fit: CoverFit }
export const GALLERY_CARD_FIELDS = 6;

export interface WorkloadSettings {
  /** person or people field: who the effort is assigned to. */
  personField: string;
  /** date, date_range or datetime field: when the work happens. */
  dateField: string;
  /** number (hours) or duration (minutes) field: how much work. */
  effortField: string;
}
export interface DispatchSettings {
  /** person / people (people rows) or link (resource rows: the linked type's records). */
  rowField: string;
  /** datetime (hour slots over a day) or date / date_range (day slots over a week). */
  startField: string;
  /** optional duration (minutes) or number (hours); a timed job without one lasts an hour. */
  durationField?: string;
}

export type ChartType = "bar" | "line" | "pie";
/** What a chart measures per group: a count of records, or an aggregate of a number field. */
export type ChartMeasure = { agg: "count" } | { agg: "sum" | "avg" | "min" | "max"; field: string };

export interface ViewDefinition {
  filter: Condition | null;
  sort: SortSpec[];
  /** A kanban's swimlanes; its columns are `kanban.statusField`. */
  groupBy: Operand | null;
  columns: string[];
  /** `coverField`: a files field; absent, no cover. */
  kanban?: {
    statusField: string; coverField?: string; fit?: CoverFit;
    /** Stage keys this view leaves out as columns (absent or empty: every stage). */
    hidden?: string[];
  };
  gallery?: GallerySettings;
  workload?: WorkloadSettings;
  dispatch?: DispatchSettings;
  /** `endField`: same kind as the start, never with a date range. */
  calendar?: {
    startField: string; endField: string | null;
    /** Absent: the month. */
    mode?: CalendarMode;
  };
  /**
   * A date range field alone, or a date/datetime start with an optional end. Arrows: the record depends on
   * the ones it links to.
   */
  timeline?: {
    startField: string; endField: string | null; dependencyField: string | null;
    /** A field key, or null for no groups. Absent: the main status. */
    groupBy?: string | null;
    /** Absent: chosen from the span. */
    zoom?: TimelineZoomSetting;
    /** A tick box field's key, or SAME_DAY_MILESTONE (the default). */
    milestone?: string;
  };
  /** One mark per `groupBy` value. */
  chart?: { type: ChartType; measure: ChartMeasure };
  form?: FormSettings;
  /** Column widths in px, by column key (table). Absent: each kind's default. */
  widths?: Record<string, number>;
  /** What each column's group footer shows (table). Absent: the kind's default. */
  summaries?: Record<string, SummaryKind>;
  /** Rows tinted by a condition (table); the first match wins. */
  colouring?: ColourRule[];
  /** A status or dropdown field; null for none. Absent: the main status. */
  colourBy?: string | null;
  /** In order, by key on the sub-item's own type. Absent: the columns they share with the board. */
  subColumns?: string[];
}

export type CalendarMode = "month" | "week" | "list";
export const CALENDAR_MODES: readonly CalendarMode[] = ["month", "week", "list"];
export type TimelineZoomSetting = "day" | "week" | "month";
/** A timeline's milestones are its one-day records. */
export const SAME_DAY_MILESTONE = "@same_day";
export const TIMELINE_ZOOMS: readonly TimelineZoomSetting[] = ["day", "week", "month"];
export const COLOUR_BY_TYPES = ["status", "select"] as const;
export const TIMELINE_GROUP_TYPES = ["status", "select", "person", "team", "checkbox"] as const;
export const COLOURED_KINDS: readonly ViewKind[] = ["calendar", "timeline", "dispatch", "gallery"];
export const MAX_SUB_COLUMNS = 30;

/** The type's role a person set, else the first live status field. */
export function mainStatus(defs: Pick<ObjectTypeDef, "fields" | "settings">): FieldDef | null {
  return rolesOf(defs).status;
}

const liveOfType = (defs: Pick<ObjectTypeDef, "fields">, key: string, types: readonly string[]) =>
  defs.fields.find((f) => f.key === key && !f.archivedAt && types.includes(f.type)) ?? null;

/** Its "Colour by", else the main status; null for none. */
export function colourFieldOf(defs: Pick<ObjectTypeDef, "fields" | "settings">, d: Pick<ViewDefinition, "colourBy">): FieldDef | null {
  if (d.colourBy === null) return null;
  return (d.colourBy ? liveOfType(defs, d.colourBy, COLOUR_BY_TYPES) : null) ?? mainStatus(defs);
}

/** Its own choice, else the main status; null for no groups. */
export function timelineGroupOf(defs: Pick<ObjectTypeDef, "fields" | "settings">, d: Pick<ViewDefinition, "timeline">): FieldDef | null {
  const g = d.timeline?.groupBy;
  if (g === null) return null;
  return (g ? liveOfType(defs, g, TIMELINE_GROUP_TYPES) : null) ?? mainStatus(defs);
}

export type SummaryKind = "none" | "sum" | "avg" | "min" | "max" | "count" | "distribution" | "span";
export const SUMMARY_KINDS: readonly SummaryKind[] = ["none", "sum", "avg", "min", "max", "count", "distribution", "span"];
/**
 * `target` is a column key for a cell rule (absent: the whole row); `name` is what the row's accessible
 * description says, so colour is never the only signal. The first matching rule wins per target; row and
 * cell rules coexist.
 */
export interface ColourRule { when: Condition; colour: string; name?: string; target?: string }
export const COLOUR_RULE_NAME_MAX = 60;
export function summaryFits(f: { type: string; options: { resultType?: string } }, kind: SummaryKind): boolean {
  const numeric = ["number", "currency", "percent", "duration", "rating"].includes(f.type) || (["formula", "rollup", "lookup", "ai"].includes(f.type) && ["number", "currency"].includes(f.options.resultType ?? ""));
  switch (kind) {
    case "none": case "count": return true;
    case "sum": case "avg": return numeric;
    case "min": case "max": return numeric || f.type === "date" || f.type === "datetime";
    case "span": return f.type === "date" || f.type === "datetime";
    case "distribution": return f.type === "status" || f.type === "select" || f.type === "checkbox";
  }
}

export const MIN_WIDTH = 60;
export const MAX_WIDTH = 800;

export interface FormSettings {
  /** Field keys asked, in order. The title is always asked first. */
  fields: string[];
  heading: string;
  intro: string;
  titleLabel: string;
  submitLabel: string;
  thanks: string;
  /** By field key. Absent: the field's name. */
  labels?: Record<string, string>;
  /** By field key ("title" for the title question). */
  help?: Record<string, string>;
  /**
   * By field key. A question that isn't asked is never required, and whatever it held is dropped when the
   * form is sent. Absent: every question is asked.
   */
  conditions?: Record<string, FormCondition>;
  /** Beyond the ones the board itself requires; only while asked. */
  required?: string[];
  /** `?<field key>=…`, `?title=…`. Absent: they're ignored. */
  prefill?: boolean;
  /** Answered only by the link (needs `prefill`); still checked like any answer. */
  hidden?: string[];
  /** An https address on the workspace's list. Absent: the thank-you message. */
  redirect?: string;
  /** An ISO instant. */
  closesAt?: string;
  /** Counted since the count began. */
  maxResponses?: number;
  /** Absent: the standard words. */
  closedMessage?: string;
}
export const FORM_LABEL_MAX = 200;
export const FORM_HELP_MAX = 500;

/**
 * `field` is an earlier question's key. `is` / `is_not` match any of the stage keys or choice ids;
 * `answered` / `unanswered` work for every question (a tick box is answered when ticked).
 */
export type FormCondition =
  | { field: string; op: "is" | "is_not"; values: string[] }
  | { field: string; op: "answered" | "unanswered" };
export const FORM_CONDITION_OPS = ["is", "is_not", "answered", "unanswered"] as const;
/** The questions `is` / `is_not` can read. */
export const FORM_CHOICE_TYPES = ["status", "select", "multi_select", "tags"] as const;
export const FORM_MAX_RESPONSES = 1_000_000;
export const FORM_CLOSED_MAX = 500;

/** Links, files, people and signatures need pickers a public form must not expose. */
export const FORM_FIELD_TYPES = [
  "text", "long_text", "email", "phone", "url", "number", "currency", "percent", "duration", "rating",
  "status", "select", "multi_select", "tags", "checkbox", "date", "datetime", "date_range",
] as const;

/** Outside its filter/sort/group, for dependents checks. */
export function definitionSettingFields(d: ViewDefinition): string[] {
  const out: Array<string | null | undefined> = [d.kanban?.statusField, d.kanban?.coverField, d.gallery?.coverField, d.calendar?.startField, d.calendar?.endField,
    d.timeline?.startField, d.timeline?.endField, d.timeline?.dependencyField, d.timeline?.groupBy, d.colourBy,
    d.timeline?.milestone === SAME_DAY_MILESTONE ? null : d.timeline?.milestone,
    d.chart && d.chart.measure.agg !== "count" ? d.chart.measure.field : null, ...(d.form?.fields ?? []),
    d.workload?.personField, d.workload?.dateField, d.workload?.effortField,
    d.dispatch?.rowField, d.dispatch?.startField, d.dispatch?.durationField];
  return out.filter((x): x is string => typeof x === "string");
}

export interface BoardView {
  /** null = the synthesised default view of a board with none saved. */
  id: string | null;
  boardId: string;
  key: string;
  name: string;
  kind: ViewKind;
  definition: ViewDefinition;
  position: number;
  /** A personal view is its creator's alone; a shared one (false) is board configuration. */
  personal: boolean;
  /** A locked shared view's definition changes only by the board owner or an admin. */
  locked: boolean;
}

/** `client_account` is shown by name. */
/** A field already keyed `created_by` or `updated_by` keeps its column (lib/ui/columns). */
export const VIEW_ATTR_COLUMNS = ["number", "title", "created_at", "updated_at", "client_account", "created_by", "updated_by"] as const;
