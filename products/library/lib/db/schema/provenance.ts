import { integer, pgTable, primaryKey, text } from "drizzle-orm/pg-core";

/**
 * What a version was made from (0058; lib/history/made-from.ts): each page version `save_page`'s `made_from` named,
 * in its order. A source is kept by its ids while they exist, and by the number and title it had when it was named;
 * `sourceSpaceId` is the space it was in then, which decides who is told of a source that has since been removed.
 */
export const versionSources = pgTable(
  "version_sources",
  {
    organisationId: text("organisation_id").notNull(),
    versionId: text("version_id").notNull(),
    position: integer("position").notNull(),
    sourcePageId: text("source_page_id"),
    sourceVersionId: text("source_version_id"),
    sourceVersion: integer("source_version").notNull(),
    sourceTitle: text("source_title").notNull(),
    sourceSpaceId: text("source_space_id"),
  },
  (t) => [primaryKey({ columns: [t.versionId, t.position] })],
);
