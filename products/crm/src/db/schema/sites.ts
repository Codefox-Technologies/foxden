import { index, pgTable, primaryKey, text, timestamp, unique } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { companies, contacts } from "./crm";

/**
 * `location` is spelled as on every other entity, so the region vocabulary stays one; `address` is the
 * street address.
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

/** Many-to-many: a contact can sit on more than one site. The pair is the primary key. */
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
