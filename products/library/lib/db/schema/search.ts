import { sql } from "drizzle-orm";
import { boolean, customType, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { PageKind } from "./spaces";

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

/**
 * One page's searchable text (0006). The page's own columns (space, kind, trashed, title, aliases)
 * are copies kept by a trigger on `pages`; the rest is lib/search/index.ts's, from the page's latest
 * version. The two documents are Postgres's, never written.
 */
export const pageSearch = pgTable("page_search", {
  pageId: text("page_id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  spaceId: text("space_id").notNull(),
  kind: text("kind").notNull().$type<PageKind>(),
  trashed: boolean("trashed").notNull().default(false),
  title: text("title").notNull(),
  aliases: text("aliases").array().notNull().default([]),
  /** The version the text is from; NULL until one is indexed. */
  version: integer("version"),
  /** The page's creation, then each indexed version's. */
  changedAt: timestamp("changed_at", { withTimezone: true }).notNull(),
  /** Everyone who wrote any version, as of the last one indexed. */
  authorIds: text("author_ids").array().notNull().default([]),
  tags: text("tags").array().notNull().default([]),
  headings: text("headings").notNull().default(""),
  body: text("body").notNull().default(""),
  /** Why a file's text could not be read (`file_texts.reason`); NULL when it could, or for a doc. */
  unsearchable: text("unsearchable"),
  /** The indexed version's front matter, keys and values in lower case (0069, `propertyIndex`); NULL for a row indexed before 0069 until the sweep reads it. */
  properties: jsonb("properties").$type<Record<string, string[]>>(),
  titleDocument: tsvector("title_document").notNull().generatedAlwaysAs(sql`library_title_document(title, aliases)`),
  document: tsvector("document").notNull().generatedAlwaysAs(sql`library_search_document(title, aliases, tags, headings, body)`),
});

/**
 * Hybrid search on or off for an organisation, an admin's switch (0052). With no row, an organisation made after 0052
 * ran is on and one that existed then is off (lib/search/hybrid-settings.ts, `HYBRID_DEFAULT`).
 */
export const searchSettings = pgTable("search_settings", {
  organisationId: text("organisation_id").primaryKey(),
  hybridOn: boolean("hybrid_on").notNull(),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Which version of a page its vectors are from (0052): the model and how many sections, 0 (and no model) for a page
 * with nothing to embed. The vectors themselves are `page_chunks`, which exists only where pgvector does and is read
 * in SQL (lib/search/hybrid.ts, lib/search/embed.ts), so it has no table here.
 */
export const pageEmbeddings = pgTable("page_embeddings", {
  pageId: text("page_id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  version: integer("version").notNull(),
  model: text("model"),
  chunks: integer("chunks").notNull(),
  /** Why the embedder refused this page at this version, code-shaped; NULL when it did not. */
  error: text("error"),
  embeddedAt: timestamp("embedded_at", { withTimezone: true }).notNull().defaultNow(),
});

/** The model an organisation's embedder last answered with, and its last refusal, code-shaped (0052). */
export const searchEmbedStatus = pgTable("search_embed_status", {
  organisationId: text("organisation_id").primaryKey(),
  model: text("model"),
  error: text("error"),
  errorAt: timestamp("error_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
