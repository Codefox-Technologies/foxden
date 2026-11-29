import { index, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./auth";

/** One CRM Copilot conversation, private to its person (migration 0106). */
export const copilotThreads = pgTable(
  "copilot_threads",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("copilot_threads_user_updated_idx").on(t.userId, t.updatedAt.desc())],
);

/** One step the copilot took in a turn: a tool it read with, and how it went. */
export interface CopilotStep {
  tool: string;
  label: string;
  status: "done" | "failed";
  ms: number;
}

/** A change the copilot proposed; it runs only when its person confirms it. */
export interface CopilotProposal {
  tool: string;
  args: Record<string, unknown>;
  summary: string;
  /** `running` is the moment between a confirm claiming it and the tool answering. */
  status: "pending" | "running" | "done" | "cancelled" | "failed";
  /** When a confirm claimed it (ISO): a change still running long after is shown as failed. */
  startedAt?: string;
  /** What happened, once it ran: a sentence and the records it touched. */
  result?: { text: string; links: { label: string; href: string }[] };
}

export const copilotMessages = pgTable(
  "copilot_messages",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id")
      .notNull()
      .references(() => copilotThreads.id, { onDelete: "cascade" }),
    /** "user" | "assistant" (CHECK in SQL). */
    role: text("role").notNull(),
    content: text("content").notNull(),
    steps: jsonb("steps").$type<CopilotStep[]>().notNull().default([]),
    proposal: jsonb("proposal").$type<CopilotProposal | null>(),
    screen: jsonb("screen").$type<Record<string, unknown> | null>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("copilot_messages_thread_idx").on(t.threadId, t.createdAt, t.id)],
);
