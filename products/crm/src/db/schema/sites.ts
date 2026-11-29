import { index, pgTable, primaryKey, text, timestamp, unique } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { companies, contacts } from "./crm";

/**
 * The places a company operates from.
 *
 * `companies.location` is one free-text region per company (0027) and answers
 * "roughly where are they". A customer with four branches needs four addresses
 * and needs people hanging off each one, which is a table.
 *
 * `location` is spelled the same as the column every other entity carries so the
 * Region vocabulary stays one vocabulary; `address` is the street address.
 */
export const sites = pgTable(
  "sites",
  {
    id: text("id").primaryKey(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    address: text("address"),
    location: text("location"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Creating "Cape Town" twice is a mistake, not a second branch.
    unique("sites_company_name_key").on(t.companyId, t.name),
    index("sites_company_idx").on(t.companyId),
  ],
);

/**
 * Which people are at which site — many-to-many, because a contact can sit on
 * more than one.
 *
 * The pair is the primary key: unlike `deal_contacts`, a membership carries no
 * state of its own, so there is nothing to address a row by.
 */
export const siteContacts = pgTable(
  "site_contacts",
  {
    siteId: text("site_id")
      .notNull()
      .references(() => sites.id, { onDelete: "cascade" }),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    addedBy: text("added_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.siteId, t.contactId] }),
    index("site_contacts_contact_idx").on(t.contactId),
  ],
);
