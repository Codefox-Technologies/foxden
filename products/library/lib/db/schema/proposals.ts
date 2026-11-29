import { boolean, integer, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Phase 3's tables for proposals (design §6.7, 0032_proposals, 0036_proposal_threads): a
 * suggestion, its changes and its review threads. Mirrors their columns (lib/db/schema.int.test.ts holds the
 * two together); their constraints live there only.
 */

/** Where a proposal came from: a person's draft in the editor's suggest mode, or an AI's whole doc over MCP. */
export type ProposalSource = "suggest" | "mcp";
export type ProposalStatus = "open" | "accepted" | "partly-accepted" | "rejected" | "withdrawn" | "superseded";
export type ChangeDecision = "accepted" | "rejected";
/** How a change that conflicts with the page's own edits was settled: the suggestion, the page's text, or the reviewer's own. */
export type ChangeResolution = "suggestion" | "page" | "edit";
/** A word diff's run, as lib/history/diff.ts makes it. */
export type PreviewOp = { op: "same" | "added" | "removed"; text: string };

export const proposals = pgTable("proposals", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  pageId: text("page_id").notNull(),
  baseVersion: integer("base_version").notNull(),
  proposerId: text("proposer_id").notNull(),
  source: text("source").notNull().$type<ProposalSource>(),
  mcpSessionId: text("mcp_session_id"),
  status: text("status").notNull().default("open").$type<ProposalStatus>(),
  /** The whole proposed doc; null once removed after `LIBRARY_CLOSED_PROPOSAL_DAYS`. */
  markdown: text("markdown"),
  note: text("note"),
  credentialFlagged: boolean("credential_flagged").notNull().default(false),
  decidedBy: text("decided_by"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  /** The last version an acceptance made. */
  decidedVersion: integer("decided_version"),
  idempotencyKey: text("idempotency_key"),
  requestHash: text("request_hash"),
  textRemovedAt: timestamp("text_removed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const proposalChanges = pgTable(
  "proposal_changes",
  {
    organisationId: text("organisation_id").notNull(),
    proposalId: text("proposal_id").notNull(),
    number: integer("number").notNull(),
    /** The base's top-level blocks [from, to) it replaces; equal for an insertion. */
    baseFrom: integer("base_from").notNull(),
    baseTo: integer("base_to").notNull(),
    baseMarkdown: text("base_markdown"),
    proposedMarkdown: text("proposed_markdown"),
    /** SHA-256 of what a reviewer is shown (lib/proposals/changes.ts `changeHash`). */
    hash: text("hash").notNull(),
    /** Fingerprints of its base blocks and their neighbours, to place it in a live doc (lib/proposals/place.ts). */
    prints: text("prints").array().notNull().default([]),
    beforePrint: text("before_print"),
    afterPrint: text("after_print"),
    /** The short word diff drawn beside the passage. */
    preview: jsonb("preview").$type<PreviewOp[]>(),
    decision: text("decision").$type<ChangeDecision>(),
    resolution: text("resolution").$type<ChangeResolution>(),
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    /** The version an accepted change went into. */
    appliedVersion: integer("applied_version"),
  },
  (t) => [primaryKey({ columns: [t.proposalId, t.number] })],
);

/** A review thread (0036): one of 0031's comment threads, on a suggestion, and on one of its changes or none. */
export const proposalThreads = pgTable("proposal_threads", {
  threadId: text("thread_id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  proposalId: text("proposal_id").notNull(),
  /** Null for the suggestion as a whole, or once the change it was on is revised away. */
  changeNumber: integer("change_number"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
