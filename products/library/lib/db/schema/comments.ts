import { boolean, integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Comments (design §6.8, 0031_comments): threads on a page, their comments and the people
 * each comment mentions. Mirrors 0031's columns (lib/db/schema.int.test.ts holds the two together); its
 * constraints live there only.
 */

/** Where a thread sits: a passage of a doc, one page of a PDF's version, the page as a whole, or a suggested change (WS3). */
export type AnchorKind = "text" | "pdf-page" | "page" | "proposal";
export type ThreadState = "anchored" | "detached";
/** What became of a person a comment names. */
export type MentionOutcome = "told" | "cannot-read" | "switched-off" | "agent" | "self";

export const commentThreads = pgTable("comment_threads", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  pageId: text("page_id").notNull(),
  /** The version the page was at when the thread was made; for a PDF's page, the file version it is on. */
  version: integer("version"),
  anchorKind: text("anchor_kind").notNull().$type<AnchorKind>(),
  /** A passage's text, as plain text of the codec's document (lib/comments/quote.ts). */
  quote: text("quote"),
  quoteBefore: text("quote_before").notNull().default(""),
  quoteAfter: text("quote_after").notNull().default(""),
  pdfPage: integer("pdf_page"),
  /** Base64 Yjs relative positions on the `default` fragment, while they belong to `anchorEpoch`. */
  anchorStart: text("anchor_start"),
  anchorEnd: text("anchor_end"),
  anchorEpoch: integer("anchor_epoch"),
  state: text("state").notNull().default("anchored").$type<ThreadState>(),
  /** The last version its quote was found in. */
  anchoredVersion: integer("anchored_version"),
  credentialFlagged: boolean("credential_flagged").notNull().default(false),
  resolvedBy: text("resolved_by"),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  createdBy: text("created_by").notNull(),
  mcpSessionId: text("mcp_session_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const comments = pgTable("comments", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  threadId: text("thread_id").notNull(),
  authorId: text("author_id").notNull(),
  /** Markdown; a mention is `[@Name](mailto:address)`. Empty once deleted. */
  body: text("body").notNull(),
  mcpSessionId: text("mcp_session_id"),
  credentialFlagged: boolean("credential_flagged").notNull().default(false),
  idempotencyKey: text("idempotency_key").notNull(),
  requestHash: text("request_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  editedAt: timestamp("edited_at", { withTimezone: true }),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

export const commentMentions = pgTable(
  "comment_mentions",
  {
    organisationId: text("organisation_id").notNull(),
    commentId: text("comment_id").notNull(),
    userId: text("user_id").notNull(),
    outcome: text("outcome").notNull().$type<MentionOutcome>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.commentId, t.userId] })],
);
