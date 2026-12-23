import { integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { identities } from "./identity";
import { appId, llmTier } from "./enums";

/**
 * The gateway answers `evaluated: true` only when the model it routed to has a row here for the calling app
 * and tier; Culpeo withholds anything else. Unmarking deletes the row; the audit log is the history.
 * `markedBy` is nullable: removing a person does not unmark what they marked.
 */
export const llmEvaluatedModels = pgTable(
  "llm_evaluated_models",
  {
    id: text("id").primaryKey(),
    app: appId("app").notNull(),
    tier: llmTier("tier").notNull(),
    model: text("model").notNull(),
    markedBy: text("marked_by").references(() => identities.id, { onDelete: "set null" }),
    markedAt: timestamp("marked_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("llm_evaluated_models_app_tier_model_uq").on(t.app, t.tier, t.model)],
);

/**
 * One row per vendor. The key is wrapped under the `llm_key` purpose and never leaves this service in the
 * clear, not even to the page that added it.
 */
export const llmProviderKeys = pgTable("llm_provider_keys", {
  provider: text("provider").primaryKey(),
  keyEncrypted: text("key_encrypted").notNull(),
  keyVersion: integer("key_version").notNull(),
  /** `key_prefix` (placed by `detectAiProvider`) or `chosen` (the owner named the vendor). */
  via: text("via").notNull(),
  addedBy: text("added_by").references(() => identities.id, { onDelete: "set null" }),
  addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
});
