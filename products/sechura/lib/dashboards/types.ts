import type { Condition, Operand } from "@/lib/core/query/ast";

/**
 * Client-safe: types only. Field operands are by KEY and must exist, with a fitting type, on every type in
 * the source. What a widget shows is always computed for the VIEWER, never the owner's.
 */
export type DashboardVisibility = "personal" | "workspace";
export type WidgetKind = "number" | "chart" | "progress" | "table" | "timeline" | "workload";
export const WIDGET_KINDS: readonly WidgetKind[] = ["number", "chart", "progress", "table", "timeline", "workload"];

export type Metric = { agg: "count" } | { agg: "sum" | "avg"; field: string };

export interface WidgetSource {
  boardIds: string[];
  /** The filter as entered (keys, labels). */
  filter: Condition | null;
}

export interface NumberUnit { currency?: string; percent?: boolean }
export interface NumberDef {
  source: WidgetSource;
  metric: Metric;
  /**
   * At save, when every type in the source agreed. A viewer gets the unit of the types they read, and this
   * only when they read none.
   */
  unit?: NumberUnit;
}
export interface ChartDef {
  source: WidgetSource;
  chart: "bar" | "line" | "pie";
  groupBy: Operand;
  /** Date and date-time operands only. */
  bucket?: "day" | "week" | "month";
  metric: Metric;
}
export interface ProgressDef { source: WidgetSource; statusField: string }
export interface TableDef {
  source: WidgetSource;
  columns: string[];
  /** At save: shown only when the viewer reads none of the source's types. */
  labels?: Record<string, string>;
  sort: { attr: "updated_at" | "created_at" | "title" | "number"; dir: "asc" | "desc" };
  limit: number;
}
export interface TimelineDef { source: WidgetSource; dateField: string; endField?: string; limit: number }
/** Over this week and the next `weeks` - 1. */
export interface WorkloadDef {
  source: WidgetSource;
  /** person or people field: who the effort is assigned to. */
  personField: string;
  /** date, date range or date-and-time field: when the work happens. */
  dateField: string;
  /** number (hours) or duration (minutes) field: how much work. */
  effortField: string;
  /** Weeks shown from the current one (1–12). */
  weeks: number;
  /** Leave out records whose stage (any status field) is done or cancelled. */
  openOnly: boolean;
}

/** Absent: its kind's own (a timeline two columns, a table the whole row, the rest one). */
export type WidgetWidth = "narrow" | "wide" | "full";
export const WIDGET_WIDTHS: readonly WidgetWidth[] = ["narrow", "wide", "full"];
export const defaultWidth = (kind: WidgetKind): WidgetWidth => (kind === "table" ? "full" : kind === "timeline" ? "wide" : "narrow");

export type WidgetDefinition = (NumberDef | ChartDef | ProgressDef | TableDef | TimelineDef | WorkloadDef) & { width?: WidgetWidth };

export interface Widget {
  id: string;
  kind: WidgetKind;
  title: string;
  position: number;
  /** Null for anyone but the owner: a shared widget's board list could name a board the viewer can't read. */
  definition: WidgetDefinition | null;
  /** For every viewer, since the definition is the owner's alone. */
  width: WidgetWidth;
}

export interface Dashboard {
  id: string;
  name: string;
  visibility: DashboardVisibility;
  ownerId: string;
  ownerName: string;
  /** The viewer is the owner (may edit). */
  mine: boolean;
  /** The owner, or an admin for a shared dashboard. */
  canManage: boolean;
  updatedAt: string;
}

export interface NumberResult { kind: "number"; value: number | null; count: number; unit?: NumberUnit }
/** `colour`: a stage's or choice's palette key. */
/** `unit`: the metric field's money or percent. */
export interface ChartResult { kind: "chart"; chart: ChartDef["chart"]; series: Array<{ key: string | null; label: string; value: number; colour?: string }>; unit?: NumberUnit }
export interface ProgressResult { kind: "progress"; done: number; total: number; share: number | null }
export interface TableResult {
  kind: "table";
  columns: Array<{ key: string; label: string }>;
  rows: Array<{ id: string; displayId: string; title: string; board: string | null; cells: Record<string, string>;
    /** A status or select cell's palette key. */
    tones?: Record<string, string>;
    /** A person or people cell's names. */
    faces?: Record<string, string[]> }>;
}
export interface TimelineResult {
  kind: "timeline";
  items: Array<{ id: string; displayId: string; title: string; start: string; end: string }>;
}
export interface WorkloadResult {
  kind: "workload";
  from: string; to: string;
  /** From readable records only, most loaded first. */
  rows: Array<{ principalId: string; name: string; assigned: number; available: number; over: boolean; count: number }>;
}

/** The message is fixed per reason and never names a board, a type or a field the viewer can't see. */
export interface WidgetError { kind: "error"; message: string }

export type WidgetResult = NumberResult | ChartResult | ProgressResult | TableResult | TimelineResult | WorkloadResult | WidgetError;

export interface DashboardData { dashboard: Dashboard; widgets: Array<{ widget: Widget; result: WidgetResult }> }
