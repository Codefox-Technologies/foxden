import { sql } from "drizzle-orm";
import { boolean, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./auth";

// Mirrors its migrations: change both together.

/** ISO 639-1, two letters. */
export const companyLanguages = pgTable(
  "company_languages",
  {
    code: text("code").primaryKey(),
    isDefault: boolean("is_default").notNull().default(false),
    addedBy: text("added_by").references(() => users.id, { onDelete: "set null" }),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("company_languages_one_default_key").on(t.isDefault).where(sql`is_default`)],
);

/** A language with no row borrows the default's. The company's name and address are never here. */
export const footerWords = pgTable("footer_words", {
  language: text("language").primaryKey(),
  why: text("why").notNull(),
  unsubscribeLabel: text("unsubscribe_label").notNull(),
  updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
