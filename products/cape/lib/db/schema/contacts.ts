import { boolean, pgTable, primaryKey, smallint, text, timestamp } from "drizzle-orm/pg-core";

export const contacts = pgTable("contacts", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  name: text("name").notNull(),
  company: text("company"),
  email: text("email"),
  notes: text("notes"),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  archivedBy: text("archived_by"),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  /** 0112: Fennec's contact for this person, and when it was offered there; null until a manager offers it. */
  fennecContactId: text("fennec_contact_id"),
  fennecOfferedAt: timestamp("fennec_offered_at", { withTimezone: true }),
});

/** A contact's numbers. `active` mirrors the contact (false once archived), so a live number is one contact's. */
export const contactNumbers = pgTable("contact_numbers", {
  contactId: text("contact_id").notNull(),
  clientId: text("client_id").notNull(),
  e164: text("e164").notNull(),
  label: text("label").notNull().default("Mobile"),
  position: smallint("position").notNull().default(0),
  active: boolean("active").notNull().default(true),
}, t => [primaryKey({ columns: [t.contactId, t.e164] })]);
