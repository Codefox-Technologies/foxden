import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { documents } from "./documents";
import { artifactRevisions } from "./evidence";

// Vulpes Library rooms by reference (migration 0034, lib/library/delivery.ts).

/** What an allow hands Library: one fetch of one sealed revision, before `expiresAt`. Only the grant's hash is kept. */
export const libraryFileGrants = pgTable(
  "library_file_grants",
  {
    id: text("id").primaryKey(),
    tokenHash: text("token_hash").notNull().unique(),
    documentId: text("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
    artifactId: text("artifact_id").notNull().references(() => artifactRevisions.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("library_file_grants_expires_idx").on(t.expiresAt)],
);

/** Each door message's id, so the same signed message is answered once. */
export const libraryDoorMessages = pgTable(
  "library_door_messages",
  {
    id: text("id").primaryKey(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("library_door_messages_received_idx").on(t.receivedAt)],
);
