import { integer, pgTable, primaryKey, text } from "drizzle-orm/pg-core";

/**
 * A source is kept by its ids while they exist, and by the number and title it had when it was named.
 * `sourceSpaceId` is the space it was in then, which decides who is told of a source since removed.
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
