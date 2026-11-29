import { boolean, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Ask's tables (design §13.2). Ask's on/off and `spaces.ask_reads` are 0039's (./suite.ts, ./spaces.ts).
 *
 * `ask_answers` (0040) is the ids-only log of each question asked: who, in which space, when, how it ended, the tiers
 * it used, the versions sent and cited, and the gateway's figures. It holds no question and no answer text
 * (question 7). Mirrors 0040's columns (lib/db/schema.int.test.ts holds the two together); its constraints live there.
 */
export type AskOutcome = "working" | "answered" | "nothing" | "limited" | "unavailable";

export const askAnswers = pgTable("ask_answers", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  askerId: text("asker_id").notNull(),
  /** The space it was asked in; null for every space the asker can read. */
  spaceId: text("space_id"),
  askedAt: timestamp("asked_at", { withTimezone: true }).notNull().defaultNow(),
  outcome: text("outcome").notNull().$type<AskOutcome>(),
  followUp: boolean("follow_up").notNull().default(false),
  tiers: text("tiers").array().notNull().default([]).$type<Array<"fast" | "best">>(),
  sentVersionIds: text("sent_version_ids").array().notNull().default([]),
  citedVersionIds: text("cited_version_ids").array().notNull().default([]),
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  latencyMs: integer("latency_ms").notNull().default(0),
  /** The page "Save as a page" made of this answer, so a second save opens it rather than making another. */
  savedPageId: text("saved_page_id"),
});
