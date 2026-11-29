import { integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import type { SuiteGraphApp } from "@codefox/shared/contracts/suite-graph.ts";

/** One page's outgoing links, rewritten from each new version of it. */
export const links = pgTable(
  "links",
  {
    organisationId: text("organisation_id").notNull(),
    fromPageId: text("from_page_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    fromVersion: integer("from_version").notNull(),
    /** As written: `Page`, `space-slug:Page`, `Page#Heading`, `fennec:deal/dl_…`, `fennec:Apex Rigging`. */
    target: text("target").notNull(),
    /** What it resolved to; NULL while unresolved or outside Library. */
    toPageId: text("to_page_id"),
    /** A typed link's frontmatter property name; NULL for a plain link. */
    linkType: text("link_type"),
    context: text("context").notNull().default(""),
    heading: text("heading"),
    /** The space it points into: the page's own for `[[Page]]`; NULL when its prefix names no space (0006). */
    targetSpaceId: text("target_space_id"),
    /** The title it names; NULL for a markdown link to a page's URL, which names the page by id. */
    targetTitle: text("target_title"),
    /** `[[Page#Heading]]`'s heading. */
    targetAnchor: text("target_anchor"),
    /** A mirrored file's link to another file by its path, as written, without its anchor; a mirror's run resolves it (0015). */
    targetPath: text("target_path"),
    /** When the link first appeared in its page: the version that wrote it, carried across later versions (0018). */
    since: timestamp("since", { withTimezone: true }).notNull().defaultNow(),
    /** A record in another product the link names by id (`fennec:deal/dl_…`): its app id, type and id; NULL otherwise (0039). */
    targetApp: text("target_app").$type<SuiteGraphApp>(),
    targetRecordType: text("target_record_type"),
    targetRecordId: text("target_record_id"),
  },
  (t) => [primaryKey({ columns: [t.fromPageId, t.ordinal] })],
);
