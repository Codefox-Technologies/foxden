import type { FieldType } from "@codefoxai/pampas-core";

export type ChartKind =
  | "bars" | "bars_multi" | "bars_thumbnails" | "histogram" | "histogram_date"
  | "rating" | "distribution" | "mean_rank" | "heat" | "text_cards" | "file_stats" | "none";

/**
 * Spec §5's answer-value table, transcribed. `satisfies` makes this total: a new
 * field type is a typecheck failure here rather than a question that silently
 * renders nothing on the Summary page.
 */
export const CHART_FOR_TYPE = {
  short_text: "text_cards",
  long_text: "text_cards",
  email: "none",
  url: "none",
  phone: "none",
  number: "histogram",
  select: "bars",
  yes_no: "bars",
  multi_select: "bars_multi",
  picture_choice: "bars_thumbnails",
  date: "histogram_date",
  rating: "rating",
  opinion_scale: "distribution",
  ranking: "mean_rank",
  matrix: "heat",
  address: "none",
  signature: "none",
  file_upload: "file_stats",
  statement: "none",
  section: "none",
} satisfies Record<FieldType, ChartKind>;
