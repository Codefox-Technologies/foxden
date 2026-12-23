import { bigserial, boolean, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { tenants } from "./scope";

/** No row = the defaults. */
export const recordingPolicies = pgTable("recording_policies", {
  tenantId: text("tenant_id").primaryKey().references(() => tenants.id, { onDelete: "restrict" }),
  recordCalls: boolean("record_calls").notNull().default(true),
  retentionDays: integer("retention_days").notNull().default(365),
  pauseLimitSeconds: integer("pause_limit_seconds").notNull().default(180),
  notice: boolean("notice").notNull().default(true),
  /** The words spoken; null = the product default (`DEFAULT_NOTICE_TEXT`). */
  noticeText: text("notice_text"),
  updatedBy: text("updated_by").references(() => users.id, { onDelete: "restrict" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Append-only. */
export const accessLog = pgTable("access_log", {
  id: bigserial("id", { mode: "bigint" }).primaryKey(),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  /** Null only when `app` names the product that acted (Fennec playing a recording, Foxden Admin setting a role). */
  userId: text("user_id").references(() => users.id, { onDelete: "restrict" }),
  app: text("app").$type<"fennec" | "codefox-admin" | "library">(),
  action: text("action").notNull(),
  subject: text("subject").notNull(),
  ip: text("ip"),
  userAgent: text("user_agent"),
  detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
}, t => [index("access_log_user_idx").on(t.userId, t.id)]);
