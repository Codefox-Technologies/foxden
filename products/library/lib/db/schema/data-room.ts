import { jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

/**
 * The old data room moved in (WS13, 0028_data_room_import): each old service an
 * organisation imported, and a ledger of every old row read and where it went. Mirrors 0028's columns
 * (lib/db/schema.int.test.ts holds the two together); its constraints live there only.
 */

export const dataRoomImports = pgTable(
  "data_room_imports",
  {
    organisationId: text("organisation_id").notNull(),
    /** The import map's name for the old service. */
    source: text("source").notNull(),
    /** SHA-256 of the old service's admin token: `/r/_admin/<token>` leads to the rooms list. Never the token. */
    adminTokenHash: text("admin_token_hash"),
    importedBy: text("imported_by").notNull(),
    firstAt: timestamp("first_at", { withTimezone: true }).notNull().defaultNow(),
    lastAt: timestamp("last_at", { withTimezone: true }).notNull().defaultNow(),
    lastReport: jsonb("last_report").$type<Record<string, unknown>>(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.source] })],
);

export type OldTable = "room" | "invitee" | "session" | "doc_read" | "section_read" | "event" | "question" | "outbox";

export const dataRoomLedger = pgTable(
  "data_room_ledger",
  {
    organisationId: text("organisation_id").notNull(),
    source: text("source").notNull(),
    oldTable: text("old_table").notNull().$type<OldTable>(),
    oldKey: text("old_key").notNull(),
    roomId: text("room_id"),
    newTable: text("new_table"),
    newKey: text("new_key"),
    /** What the old row said that Library has no column for. */
    detail: jsonb("detail").$type<Record<string, unknown>>(),
    importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.source, t.oldTable, t.oldKey] })],
);
