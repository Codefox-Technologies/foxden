import {
  bigint,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { deals } from "./crm";

/**
 * Append-only Claude prediction history per opportunity (brief §10). Never
 * UPDATE a probability — insert a new row so accuracy can be measured over time.
 * The latest prediction is `ORDER BY created_at DESC LIMIT 1`. Kept separate from
 * the fixed stage probability (crm.pipelineStages.probability), which it never
 * overwrites. `close_probability` is 0-100 (percent).
 */
export const dealPredictions = pgTable(
  "deal_predictions",
  {
    id: text("id").primaryKey(),
    dealId: text("deal_id")
      .notNull()
      .references(() => deals.id, { onDelete: "cascade" }),
    closeProbability: integer("close_probability").notNull(),
    predictedClose: date("predicted_close"),
    riskLevel: text("risk_level").notNull(),
    confidence: text("confidence").notNull(),
    topPositiveFactors: jsonb("top_positive_factors").$type<string[]>().notNull().default([]),
    topRiskFactors: jsonb("top_risk_factors").$type<string[]>().notNull().default([]),
    recommendedAction: text("recommended_action"),
    modelVersion: text("model_version"),
    promptVersion: text("prompt_version"),
    actualOutcome: text("actual_outcome"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("deal_predictions_deal_created_idx").on(t.dealId, t.createdAt.desc())],
);

/**
 * Locked monthly forecast snapshots (brief §18). A nightly job freezes the
 * current forecast for each near-future month; the forecast-error report then
 * compares the forecast locked entering a month against that month's actual
 * closed-won. Without a snapshot there is nothing to measure error against — the
 * live forecast always agrees with itself. One row per (day, forecast month,
 * currency) — USD and AED forecasts are separate numbers, never a sum.
 */
export const forecastSnapshots = pgTable(
  "forecast_snapshots",
  {
    id: text("id").primaryKey(),
    /** The UTC day this forecast was locked in. */
    snapshotOn: date("snapshot_on").notNull(),
    /** The month being forecast, YYYY-MM. */
    forecastMonth: text("forecast_month").notNull(),
    /** Currency of the three figures below. 'MIXED' marks pre-0071 blended rows. */
    currency: text("currency").notNull().default("USD"),
    openCentimes: bigint("open_centimes", { mode: "bigint" }).notNull().default(0n),
    standardCentimes: bigint("standard_centimes", { mode: "bigint" }).notNull().default(0n),
    claudeCentimes: bigint("claude_centimes", { mode: "bigint" }).notNull().default(0n),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("forecast_snapshots_day_month_currency_uq").on(
      t.snapshotOn,
      t.forecastMonth,
      t.currency,
    ),
  ],
);

/**
 * Claude-written team-insights summary (brief §26). Generated once a day by a
 * nightly job so the dashboard reads a stored paragraph rather than making a
 * gateway call on every load. One row per day (unique) — the job upserts.
 */
export const teamNarratives = pgTable("team_narratives", {
  id: text("id").primaryKey(),
  generatedOn: date("generated_on").notNull().unique(),
  narrative: text("narrative").notNull(),
  modelVersion: text("model_version"),
  promptVersion: text("prompt_version"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
