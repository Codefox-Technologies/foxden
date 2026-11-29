import { bigint, boolean, integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import type { FilingSource } from "@codefox/shared/contracts/library-filing.ts";
import type { SuiteGraphApp } from "@codefox/shared/contracts/suite-graph.ts";
import type { LibraryObjectApp } from "@codefox/shared/storage/library-apps.ts";

/** Ask on or off for an organisation, an admin's switch (0039). No row is the default, on. */
export const askSettings = pgTable("ask_settings", {
  organisationId: text("organisation_id").primaryKey(),
  askOn: boolean("ask_on").notNull(),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** An organisation's links into one suite product, an admin's switch (0039). No row is the default, off. */
export const suiteSettings = pgTable(
  "suite_settings",
  {
    organisationId: text("organisation_id").notNull(),
    app: text("app").notNull().$type<SuiteGraphApp>(),
    linksOn: boolean("links_on").notNull(),
    updatedBy: text("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.app] })],
);

/**
 * Each version a product filed here (0042, the suite's document home): one row per (organisation, source,
 * document, version), written with the version, so a filing sent again gets the same page and files nothing twice.
 * The page is the one whose `import_key` is `<source>:<document id>`.
 */
export const suiteFilings = pgTable(
  "suite_filings",
  {
    organisationId: text("organisation_id").notNull(),
    source: text("source").notNull().$type<FilingSource>(),
    documentId: text("document_id").notNull(),
    version: integer("version").notNull(),
    pageId: text("page_id").notNull(),
    filedAt: timestamp("filed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.source, t.documentId, t.version] })],
);

/**
 * Every product's file bytes, kept here (0074): the product's own key
 * naming a blob. A referrer of the blob as `blob_refs` is, counted by the same mark.
 */
export const suiteObjects = pgTable(
  "suite_objects",
  {
    app: text("app").notNull().$type<LibraryObjectApp>(),
    key: text("key").notNull(),
    hash: text("hash").notNull(),
    size: bigint("size", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.app, t.key] })],
);
