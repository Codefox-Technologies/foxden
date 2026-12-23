import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

/** Mirrors 0110's columns; the constraints live in the SQL. */

export const doorPeople = pgTable("door_people", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  /** Fennec's ids, for the client and the person there. */
  companyId: text("company_id").notNull(),
  companyName: text("company_name").notNull(),
  contactId: text("contact_id").notNull(),
  name: text("name").notNull(),
  email: text("email").notNull(),
  letInBy: text("let_in_by").notNull(),
  letInAt: timestamp("let_in_at", { withTimezone: true }).notNull().defaultNow(),
  lastInAt: timestamp("last_in_at", { withTimezone: true }),
  shutOutAt: timestamp("shut_out_at", { withTimezone: true }),
  shutOutBy: text("shut_out_by"),
});

export const doorSessions = pgTable("door_sessions", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  email: text("email").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
