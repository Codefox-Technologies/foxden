import { boolean, date, index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export { jobOutbox } from "@codefox/shared/db/chassis-schema.ts";

// No FK to anything — ledger rows must survive the deletion of what they record.
export const deletionLedger = pgTable(
  "deletion_ledger",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(), // 'response' | 'draft' | 'file' | 'upload_session' | 'export' | 'ai_run'
    targetId: text("target_id").notNull(),
    formId: text("form_id"),
    reason: text("reason").notNull(), // 'rights_delete' | 'retention' | 'tombstone' | 'draft_expiry' | 'session_expiry' | 'export_retention' | 'unreferenced' | 'test_purge' | 'response_deleted'
    storageKeys: text("storage_keys").array().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("deletion_ledger_created_idx").on(t.createdAt)],
);

export const instanceSettings = pgTable("instance_settings", {
  id: text("id").primaryKey().default("default"),
  orgName: text("org_name"),
  operatorContact: text("operator_contact"),
  reminderCadenceDays: integer("reminder_cadence_days").notNull().default(3),
  reminderCap: integer("reminder_cap").notNull().default(3),
  draftRetentionDays: integer("draft_retention_days").notNull().default(30),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  emailDailyCeiling: integer("email_daily_ceiling").notNull().default(2000), // appended by 0005
  // The captcha keys saved in Pampas' own settings, all three or none (0021). The server's .env keys win when set.
  captchaProvider: text("captcha_provider").$type<"turnstile" | "hcaptcha">(),
  captchaSiteKey: text("captcha_site_key"),
  captchaSecretEnc: text("captcha_secret_enc"),
});

export const outboundEmailCounters = pgTable("outbound_email_counters", {
  day: date("day").primaryKey(),
  count: integer("count").notNull().default(0),
  ceilingNotified: boolean("ceiling_notified").notNull().default(false),
});
