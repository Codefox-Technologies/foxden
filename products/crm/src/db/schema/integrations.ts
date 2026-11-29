import { sql } from "drizzle-orm";
import { index, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { companies, contacts } from "./crm";

/**
 * Per-user Google OAuth connection. `tokenCache` is an AES-256-GCM
 * encrypted JSON blob ({refreshToken, accessToken, expiresAt}) — the
 * key is derived from APP_SECRET (see common/crypto.ts), so a DB dump
 * alone never yields usable tokens.
 */
export const googleConnections = pgTable("google_connections", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  accountEmail: text("account_email"),
  tokenCache: text("token_cache").notNull(),
  scopes: text("scopes").notNull().default(""),
  // Auto-sync bookkeeping: last successful background sync + the last error
  // (null = healthy). Written only by the worker's google.auto_sync job.
  autoSyncAt: timestamp("auto_sync_at", { withTimezone: true }),
  autoSyncNote: text("auto_sync_note"),
  // First-run backfill resume point: the index of the next contact chunk to
  // run (null = not backfilling), and when that backfill began. Without them a
  // book too large for one tick restarted at chunk 0 every tick and never
  // reached the tail.
  backfillCursor: integer("backfill_cursor"),
  backfillStartedAt: timestamp("backfill_started_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Per-user Microsoft 365 (Outlook mail + calendar) connection, the twin of
 * `google_connections` column for column, so the one sync brain
 * (`integrations/google/auto-sync.ts`) keeps the same bookkeeping for both.
 * Its own table rather than a provider column on the Google one: a person may
 * connect both, and every Google read keys on `user_id` alone, so a second row
 * per user there would have meant touching each of them. `tokenCache` is
 * encrypted under its own key purpose (`microsoft-token`).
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
 * Ledger of Gmail / Outlook messages and Google / Outlook calendar events
 * already synced onto a contact's timeline. Shared by both providers: a
 * message read from a Gmail mailbox and an Outlook one carries the same
 * Message-ID, so it is one row and one timeline entry. Outlook events are keyed
 * `ms:<iCalUId>` so they can never collide with a Google event id.
 *
 * The unique key is deliberately NOT per-user: external_id is the
 * RFC Message-ID header (emails) or the event id (calendar) — stable across
 * every rep's mailbox — so two connected reps on the same thread still produce
 * one timeline entry per contact. `fingerprint` (event start) detects
 * reschedules so the existing activity is moved, not duplicated.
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
     * When the lead-stage machine was last allowed to look at this booking.
     * Null means never — the row was claimed for its timeline stub while
     * `calendar_lead_status` was off, so the booking still has its one turn
     * coming. Separate from the claim because the timeline and the funnel are
     * switched on independently (play 19).
     */
    stageSeenAt: timestamp("stage_seen_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("google_synced_items_key").on(t.itemKind, t.externalId, t.contactId),
    // Every timeline delete nulls this column by value (deleteActivity), and the
    // residue listing joins on it. Partial: a retracted row is already NULL and
    // is never looked up.
    index("google_synced_items_activity_idx")
      .on(t.activityId)
      .where(sql`${t.activityId} IS NOT NULL`),
  ],
);

/**
 * Team-wide engagement snapshot, one row per company, written by the
 * `engagement.recompute` worker job. Aggregates only — never message
 * subjects or bodies.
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
