import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type { EmailDocument } from "@/lib/design/document";
import { users } from "./auth";

// Mirrors its migrations: change both together.

export const templates = pgTable(
  "templates",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    document: jsonb("document").$type<EmailDocument>().notNull(),
    starter: text("starter"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [index("templates_live_idx").on(t.updatedAt.desc(), t.id.desc()).where(sql`archived_at IS NULL`)],
);

/** Served publicly by its random name. */
export const images = pgTable(
  "images",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull().unique("images_name_key"),
    originalName: text("original_name").notNull().default(""),
    mime: text("mime").notNull().$type<"image/png" | "image/jpeg" | "image/gif">(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    bytes: integer("bytes").notNull(),
    madeByAi: boolean("made_by_ai").notNull().default(false),
    aiPrompt: text("ai_prompt"),
    /** The same ask sent again finds this picture. */
    aiRequestId: text("ai_request_id"),
    /** Only for a picture wider than 640. */
    smallName: text("small_name"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("images_created_idx").on(t.createdAt.desc(), t.id.desc()),
    uniqueIndex("images_ai_request_idx").on(t.createdBy, t.aiRequestId).where(sql`ai_request_id IS NOT NULL`),
    uniqueIndex("images_small_name_key").on(t.smallName),
  ],
);
