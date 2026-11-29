import { bigint, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { AccessChangeEntry } from "@codefox/shared/contracts/revocations.ts";

/** Foxden Admin's access feed, folded, one row per Admin origin (0015, lib/access/store.ts). */
export const accessFeed = pgTable("access_feed", {
  origin: text("origin").primaryKey(),
  cursor: text("cursor").notNull(),
  entries: jsonb("entries").$type<AccessChangeEntry[]>().notNull().default([]),
  version: bigint("version", { mode: "number" }).notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
