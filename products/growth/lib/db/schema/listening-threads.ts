import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { users } from "./auth";

export const listeningThreads = pgTable("listening_threads", {
  id: text("id").primaryKey(),
  url: text("url").notNull().unique(),
  label: text("label").notNull(),
  createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
  untilAt: timestamp("until_at", { withTimezone: true }).notNull(),
  stoppedAt: timestamp("stopped_at", { withTimezone: true }),
  nextReadAt: timestamp("next_read_at", { withTimezone: true }).notNull(),
  lastReadAt: timestamp("last_read_at", { withTimezone: true }),
  detail: text("detail"),
}, t => [index("listening_threads_due").on(t.nextReadAt).where(sql`${t.stoppedAt} IS NULL`)]);
