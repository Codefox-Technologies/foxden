import { integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { identities } from "./identity";
import { appId, llmTier } from "./enums";

/**
 * The models an owner has marked evaluated for an (app, tier) — migration
 * 0031, read by `modules/llm/evaluated.ts`. The gateway answers
 * `evaluated: true` for a completion only when the model it routed to has a
 * row here for the calling app and the requested tier; a product whose tier
 * answers its customers unreviewed (Culpeo's visitor replies) withholds
 * anything else.
 *
 * Unmarking deletes the row; the audit log is the history. `markedBy` is
 * nullable for the same reason `audit_log`'s actor is: removing a person does
 * not unmark what they marked.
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
 * Model vendor keys pasted on the AI gateway page (migration 0036), read and
 * written by `modules/llm/keys.ts`. One row per vendor; the key is wrapped
 * under the `llm_key` purpose and never leaves this service in the clear,
 * not even to the console page that added it.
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
