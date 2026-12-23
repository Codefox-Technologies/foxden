import { sql } from "drizzle-orm";
import { index, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { companies, contacts } from "./crm";

/**
 * `tokenCache` is an AES-256-GCM encrypted JSON blob ({refreshToken, accessToken, expiresAt}), its key
 * derived from APP_SECRET (common/crypto.ts), so a DB dump alone never yields usable tokens.
 */
export const googleConnections = pgTable("google_connections", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  accountEmail: text("account_email"),
  tokenCache: text("token_cache").notNull(),
  scopes: text("scopes").notNull().default(""),
  // Last successful background sync and the last error (null = healthy). Written only by the worker's
  // google.auto_sync job.
  autoSyncAt: timestamp("auto_sync_at", { withTimezone: true }),
  autoSyncNote: text("auto_sync_note"),
  // First-run backfill resume point: the index of the next contact chunk (null = not backfilling), and when
  // it began. Without it a book too large for one tick restarts at chunk 0 every tick.
  backfillCursor: integer("backfill_cursor"),
  backfillStartedAt: timestamp("backfill_started_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * The twin of `google_connections` column for column, so the one sync brain
 * (`integrations/google/auto-sync.ts`) serves both. Its own table: a person may connect both, and every
 * Google read keys on `user_id` alone. `tokenCache` is encrypted under its own key purpose
 * (`microsoft-token`).
 */
export const microsoftConnections = pgTable("microsoft_connections", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  accountEmail: text("account_email"),
  /** The directory the mailbox lives in (`tid`), checked against ENTRA_ALLOWED_TENANTS on connect. */
  tenantId: text("tenant_id"),
  tokenCache: text("token_cache").notNull(),
  scopes: text("scopes").notNull().default(""),
  autoSyncAt: timestamp("auto_sync_at", { withTimezone: true }),
  autoSyncNote: text("auto_sync_note"),
  backfillCursor: integer("backfill_cursor"),
  backfillStartedAt: timestamp("backfill_started_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Messages and calendar events already synced onto a contact's timeline, from both providers. The unique
 * key is deliberately NOT per-user: external_id is the RFC Message-ID (emails) or the event id, the same
 * in every mailbox, so two reps on one thread make one entry. Outlook events are keyed `ms:<iCalUId>`, so
 * they never collide with a Google id. `fingerprint` (event start) detects reschedules, so the activity is
 * moved, not duplicated.
 */
export const googleSyncedItems = pgTable(
  "google_synced_items",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    itemKind: text("item_kind").notNull(), // 'email' | 'event'
    externalId: text("external_id").notNull(),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    activityId: text("activity_id"),
    fingerprint: text("fingerprint"),
    /**
     * When the lead-stage machine last looked at this booking. Null: never, because `calendar_lead_status` was
     * off when the row was claimed, so the booking still has its one turn coming.
     */
    stageSeenAt: timestamp("stage_seen_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("google_synced_items_key").on(t.itemKind, t.externalId, t.contactId),
    // Every timeline delete nulls this column by value (deleteActivity), and the residue listing joins on it.
    // Partial: a retracted row is already NULL.
    index("google_synced_items_activity_idx")
      .on(t.activityId)
      .where(sql`${t.activityId} IS NOT NULL`),
  ],
);

/**
 * One row per company, written by the `engagement.recompute` job. Aggregates only, never message subjects
 * or bodies.
 */
export const companyEngagement = pgTable("company_engagement", {
  companyId: text("company_id")
    .primaryKey()
    .references(() => companies.id, { onDelete: "cascade" }),
  messages90d: integer("messages_90d").notNull().default(0),
  inbound90d: integer("inbound_90d").notNull().default(0),
  outbound90d: integer("outbound_90d").notNull().default(0),
  lastInboundAt: timestamp("last_inbound_at", { withTimezone: true }),
  lastOutboundAt: timestamp("last_outbound_at", { withTimezone: true }),
  score: integer("score").notNull().default(0),
  computedAt: timestamp("computed_at", { withTimezone: true }).notNull().defaultNow(),
});
