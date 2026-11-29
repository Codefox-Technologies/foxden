import { boolean, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * 0060's proposed pages (build phase release 3, item 6; lib/proposals/new-page.ts): an AI's new doc in a space where AI
 * only suggests, waiting for a person to accept it into the tree. Mirrors the table's columns (lib/db/schema.int.test.ts
 * holds the two together); its constraints live there only.
 */

export type PageProposalStatus = "open" | "accepted" | "rejected" | "withdrawn" | "superseded";

export const pageProposals = pgTable("page_proposals", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  spaceId: text("space_id").notNull(),
  parentId: text("parent_id"),
  title: text("title").notNull(),
  pageKey: text("page_key"),
  /** The proposed doc, held only while it waits. */
  markdown: text("markdown"),
  note: text("note"),
  proposerId: text("proposer_id").notNull(),
  mcpSessionId: text("mcp_session_id"),
  status: text("status").notNull().default("open").$type<PageProposalStatus>(),
  credentialFlagged: boolean("credential_flagged").notNull().default(false),
  idempotencyKey: text("idempotency_key").notNull(),
  requestHash: text("request_hash").notNull(),
  decidedBy: text("decided_by"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  /** The page accepting made. */
  pageId: text("page_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
