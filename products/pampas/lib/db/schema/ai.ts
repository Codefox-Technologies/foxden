import { index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { forms } from "./forms";

export type AiFeature = "generate" | "summarise" | "brief";

export const aiRuns = pgTable(
  "ai_runs",
  {
    id: text("id").primaryKey(),
    formId: text("form_id").notNull().references(() => forms.id, { onDelete: "cascade" }),
    feature: text("feature").$type<AiFeature>().notNull(),
    filterHash: text("filter_hash").notNull(),
    responsesRevision: integer("responses_revision").notNull(),
    promptVersion: text("prompt_version").notNull(),
    responseIds: text("response_ids").array().notNull().default([]),
    model: text("model").notNull(),
    tier: text("tier").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    latencyMs: integer("latency_ms").notNull().default(0),
    output: jsonb("output").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("ai_runs_cache_uq").on(t.formId, t.feature, t.filterHash, t.responsesRevision, t.promptVersion),
    index("ai_runs_form_created_idx").on(t.formId, t.createdAt),
  ],
);
