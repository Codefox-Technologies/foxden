import { and, eq, inArray } from "drizzle-orm";
import type { Field, FieldType } from "@codefoxai/pampas-core";
import { db } from "@/lib/db/client";
import { answers, files, formVersions, responses } from "@/lib/db/schema";
import { answerText } from "@/lib/responses/answer-text";
import { responseFilterWhere, type ResponseFilter } from "@/lib/responses/filter";
import { CHART_FOR_TYPE, type ChartKind } from "./chart-for-type";

export const LONG_TEXT_SAMPLE_LIMIT = 20;
/** Latest values shown on a card with nothing to chart (an email, an address), when the caller asks for them. */
export const RECENT_VALUE_LIMIT = 5;

export interface QuestionSeries {
  fieldKey: string;
  type: FieldType;
  label: string;
  chart: ChartKind;
  versionNumbers: number[];
  retyped: boolean;
  answered: number;
  /** Matrix (heat) buckets carry the structured `row`/`column` label pair. */
  buckets: Array<{ id: string; label: string; row?: string; column?: string; count: number; removed?: boolean }>;
  numeric?: { mean: number; median: number; min: number; max: number };
  samples?: string[];
  totalBytes?: number;
}

interface SeriesAccumulator {
  fieldKey: string;
  type: FieldType;
  fields: Map<number, Field>;
  versionNumbers: Set<number>;
  responseIds: Set<string>;
  values: number[];
  samples: Array<{ value: string; submittedAt: Date | null }>;
  counts: Map<string, number>;
  ranks: Map<string, { total: number; appearances: number }>;
  labels: Map<string, { label: string; version: number }>;
  /** Matrix cell ids → the structured row/column label pair, newest version wins. */
  cells: Map<string, { row: string; column: string; version: number }>;
  totalBytes: number;
}

function numericSummary(values: number[]): QuestionSeries["numeric"] {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
  return {
    mean: values.reduce((sum, value) => sum + value, 0) / values.length,
    median,
    min: sorted[0],
    max: sorted[sorted.length - 1],
  };
}

function fieldInVersion(version: typeof formVersions.$inferSelect, fieldKey: string): Field | undefined {
  return version.definition.fields.find((field) => field.key === fieldKey);
}

function optionLabel(field: Field, id: string): string | undefined {
  return field.options?.find((option) => option.id === id)?.label;
}

/** Every "other:<text>" answer counts in one Other bucket; the typed text is not an option. */
const OTHER_BUCKET = "other:";
function choiceBucket(value: string): string {
  return value.startsWith(OTHER_BUCKET) ? OTHER_BUCKET : value;
}
function choiceLabel(field: Field, id: string): string | undefined {
  return id === OTHER_BUCKET ? "Other" : optionLabel(field, id);
}

function rememberLabel(series: SeriesAccumulator, id: string, label: string | undefined, version: number): void {
  if (!label) return;
  const current = series.labels.get(id);
  if (!current || current.version <= version) series.labels.set(id, { label, version });
}

function rememberCell(series: SeriesAccumulator, id: string, row: string, column: string, version: number): void {
  const current = series.cells.get(id);
  if (!current || current.version <= version) series.cells.set(id, { row, column, version });
}

function addCount(series: SeriesAccumulator, id: string, amount = 1): void {
  series.counts.set(id, (series.counts.get(id) ?? 0) + amount);
}

function currentField(series: SeriesAccumulator): [number, Field] {
  return [...series.fields.entries()].sort(([a], [b]) => b - a)[0];
}

function seedCurrentBuckets(series: SeriesAccumulator, field: Field): void {
  if (["select", "multi_select", "picture_choice"].includes(series.type)) {
    for (const option of field.options ?? []) {
      if (!series.counts.has(option.id)) series.counts.set(option.id, 0);
      if (!series.labels.has(option.id)) rememberLabel(series, option.id, option.label, Number.MAX_SAFE_INTEGER);
    }
  } else if (series.type === "yes_no") {
    if (!series.counts.has("true")) series.counts.set("true", 0);
    if (!series.counts.has("false")) series.counts.set("false", 0);
    rememberLabel(series, "true", "Yes", Number.MAX_SAFE_INTEGER);
    rememberLabel(series, "false", "No", Number.MAX_SAFE_INTEGER);
  } else if (series.type === "rating" || series.type === "opinion_scale") {
    if (field.scale) {
      for (let value = field.scale.min; value <= field.scale.max; value++) {
        if (!series.counts.has(String(value))) series.counts.set(String(value), 0);
      }
    }
  } else if (series.type === "ranking") {
    for (const option of field.options ?? []) {
      if (!series.ranks.has(option.id)) series.ranks.set(option.id, { total: 0, appearances: 0 });
      if (!series.labels.has(option.id)) rememberLabel(series, option.id, option.label, Number.MAX_SAFE_INTEGER);
    }
  } else if (series.type === "matrix") {
    for (const row of field.rows ?? []) {
      for (const column of field.columns ?? []) {
        const id = `${row.id}:${column.id}`;
        if (!series.counts.has(id)) series.counts.set(id, 0);
        if (!series.labels.has(id)) rememberLabel(series, id, `${row.label}: ${column.label}`, Number.MAX_SAFE_INTEGER);
        if (!series.cells.has(id)) rememberCell(series, id, row.label, column.label, Number.MAX_SAFE_INTEGER);
      }
    }
  }
}

function removedFrom(field: Field, type: FieldType, id: string): boolean {
  if (["select", "multi_select", "picture_choice", "ranking"].includes(type)) {
    if (id === OTHER_BUCKET && type !== "ranking") return false;
    return !field.options?.some((option) => option.id === id);
  }
  if (type === "matrix") {
    const separator = id.indexOf(":");
    const rowId = id.slice(0, separator);
    const columnId = id.slice(separator + 1);
    return !field.rows?.some((row) => row.id === rowId)
      || !field.columns?.some((column) => column.id === columnId);
  }
  return false;
}

function bucketsFor(series: SeriesAccumulator, field: Field): QuestionSeries["buckets"] {
  seedCurrentBuckets(series, field);
  const source = series.type === "ranking"
    ? [...series.ranks].map(([id, rank]) => [id, rank.appearances ? rank.total / rank.appearances : 0] as const)
    : [...series.counts];
  const numericIds = ["number", "rating", "opinion_scale"].includes(series.type);
  // Choices keep the current form's option order (removed ones after, by id), so equal counts never shuffle.
  const optionRank = (id: string) => field.options?.findIndex((option) => option.id === id) ?? -1;
  source.sort(([a], [b]) => {
    if (numericIds) return Number(a) - Number(b);
    const [rankA, rankB] = [optionRank(a), optionRank(b)];
    if (rankA !== rankB && (rankA >= 0 || rankB >= 0)) return rankA < 0 ? 1 : rankB < 0 ? -1 : rankA - rankB;
    return a.localeCompare(b);
  });
  return source.map(([id, count]) => {
    const removed = removedFrom(field, series.type, id);
    const cell = series.cells.get(id);
    return {
      id,
      label: series.labels.get(id)?.label ?? id,
      ...(cell ? { row: cell.row, column: cell.column } : {}),
      count,
      ...(removed ? { removed: true } : {}),
    };
  });
}

/**
 * Aggregate filtered answer rows by the field definition pinned to each response.
 * `recentValues` adds the latest few answers to cards with nothing to chart
 * (email, URL, phone, address); off by default, so the API and MCP summaries
 * never start carrying personal answers.
 */
export async function aggregateSummary(
  formId: string,
  filter: ResponseFilter,
  opts: { testMode?: boolean; recentValues?: boolean } = {},
): Promise<QuestionSeries[]> {
  const [rows, fileRows] = await Promise.all([
    db
      .select({
        responseId: answers.responseId,
        versionId: answers.versionId,
        fieldKey: answers.fieldKey,
        value: answers.value,
        submittedAt: responses.submittedAt,
      })
      .from(answers)
      .innerJoin(responses, eq(responses.id, answers.responseId))
      .where(and(eq(answers.formId, formId), responseFilterWhere(formId, filter, opts))),
    db
      .select({
        responseId: files.responseId,
        versionId: responses.versionId,
        fieldId: files.fieldId,
        size: files.size,
      })
      .from(files)
      .innerJoin(responses, eq(responses.id, files.responseId))
      .where(responseFilterWhere(formId, filter, opts)),
  ]);

  const versionIds = [...new Set([...rows, ...fileRows].map((row) => row.versionId))];
  if (!versionIds.length) return [];
  const versions = await db.select().from(formVersions).where(inArray(formVersions.id, versionIds));
  const versionById = new Map(versions.map((version) => [version.id, version]));
  const accumulators = new Map<string, SeriesAccumulator>();
  const typesByKey = new Map<string, Set<FieldType>>();

  for (const row of rows) {
    if (row.value === null) continue;
    const version = versionById.get(row.versionId);
    if (!version) continue;
    const field = fieldInVersion(version, row.fieldKey);
    if (!field) continue;
    // §5: statement/section yield no Answer rows — a stray one never becomes a series.
    if (field.type === "statement" || field.type === "section") continue;
    const id = `${row.fieldKey}\0${field.type}`;
    let series = accumulators.get(id);
    if (!series) {
      series = {
        fieldKey: row.fieldKey,
        type: field.type,
        fields: new Map(),
        versionNumbers: new Set(),
        responseIds: new Set(),
        values: [],
        samples: [],
        counts: new Map(),
        ranks: new Map(),
        labels: new Map(),
        cells: new Map(),
        totalBytes: 0,
      };
      accumulators.set(id, series);
    }
    series.fields.set(version.number, field);
    series.versionNumbers.add(version.number);
    series.responseIds.add(row.responseId);
    const keyTypes = typesByKey.get(row.fieldKey) ?? new Set<FieldType>();
    keyTypes.add(field.type);
    typesByKey.set(row.fieldKey, keyTypes);

    if (CHART_FOR_TYPE[field.type] === "text_cards" && typeof row.value === "string") {
      series.samples.push({ value: row.value, submittedAt: row.submittedAt });
    } else if (["number", "rating", "opinion_scale"].includes(field.type) && typeof row.value === "number") {
      series.values.push(row.value);
      addCount(series, String(row.value));
    } else if (field.type === "select" || field.type === "picture_choice") {
      if (typeof row.value === "string" && row.value !== "") {
        const id = choiceBucket(row.value);
        addCount(series, id);
        rememberLabel(series, id, choiceLabel(field, id), version.number);
      }
    } else if (field.type === "yes_no" && typeof row.value === "boolean") {
      addCount(series, String(row.value));
    } else if (field.type === "multi_select" && Array.isArray(row.value)) {
      for (const optionId of row.value) {
        if (typeof optionId !== "string" || optionId === "") continue;
        const id = choiceBucket(optionId);
        addCount(series, id);
        rememberLabel(series, id, choiceLabel(field, id), version.number);
      }
    } else if (field.type === "ranking" && Array.isArray(row.value)) {
      row.value.forEach((optionId, index) => {
        const rank = series!.ranks.get(optionId) ?? { total: 0, appearances: 0 };
        rank.total += index + 1;
        rank.appearances += 1;
        series!.ranks.set(optionId, rank);
        rememberLabel(series!, optionId, optionLabel(field, optionId), version.number);
      });
    } else if (field.type === "matrix" && typeof row.value === "object" && !Array.isArray(row.value)) {
      for (const [rowId, selected] of Object.entries(row.value)) {
        const rowLabel = field.rows?.find((item) => item.id === rowId)?.label ?? rowId;
        for (const columnId of Array.isArray(selected) ? selected : [selected]) {
          const id = `${rowId}:${columnId}`;
          const columnLabel = field.columns?.find((item) => item.id === columnId)?.label ?? columnId;
          addCount(series, id);
          rememberLabel(series, id, `${rowLabel}: ${columnLabel}`, version.number);
          rememberCell(series, id, rowLabel, columnLabel, version.number);
        }
      }
    } else if (field.type === "date" && typeof row.value === "string") {
      addCount(series, row.value);
    } else if (field.type === "file_upload" && Array.isArray(row.value)) {
      addCount(series, "files", row.value.length);
      rememberLabel(series, "files", "Files", version.number);
    } else if (opts.recentValues && CHART_FOR_TYPE[field.type] === "none" && field.type !== "signature") {
      const text = answerText(field, row.value);
      if (text) series.samples.push({ value: text, submittedAt: row.submittedAt });
    }
  }

  for (const row of fileRows) {
    const version = versionById.get(row.versionId);
    const field = version?.definition.fields.find((candidate) => candidate.id === row.fieldId);
    if (!version || !field || field.type !== "file_upload") continue;
    const series = accumulators.get(`${field.key}\0${field.type}`);
    if (series) series.totalBytes += row.size;
  }

  return [...accumulators.values()].map((series) => {
    const [, field] = currentField(series);
    const chart = CHART_FOR_TYPE[series.type];
    const latest = (limit: number) => series.samples
      .sort((a, b) => (b.submittedAt?.getTime() ?? 0) - (a.submittedAt?.getTime() ?? 0))
      .slice(0, limit)
      .map((sample) => sample.value);
    return {
      fieldKey: series.fieldKey,
      type: series.type,
      label: field.label,
      chart,
      versionNumbers: [...series.versionNumbers].sort((a, b) => a - b),
      retyped: (typesByKey.get(series.fieldKey)?.size ?? 0) > 1,
      answered: series.responseIds.size,
      buckets: chart === "none" || chart === "text_cards" ? [] : bucketsFor(series, field),
      ...(["number", "rating", "opinion_scale"].includes(series.type)
        ? { numeric: numericSummary(series.values) }
        : {}),
      ...(chart === "text_cards" ? { samples: latest(LONG_TEXT_SAMPLE_LIMIT) } : {}),
      ...(chart === "none" && series.samples.length ? { samples: latest(RECENT_VALUE_LIMIT) } : {}),
      ...(chart === "file_stats" ? { totalBytes: series.totalBytes } : {}),
    };
  });
}
