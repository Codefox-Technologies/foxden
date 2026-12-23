import { sql } from "drizzle-orm";
import { index, jsonb, pgTable, text, timestamp, unique, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { contacts, deals } from "./crm";
import { leads } from "./leads";

/**
 * The OTHER people on an opportunity. `deals.contactId` stays the primary contact: NOT NULL, and read by
 * attribution, the Pulse handoff, call matching and every export. In its own module because it references
 * `deals`, `contacts` AND `leads`, which would be an import cycle elsewhere.
 */
export const dealContacts = pgTable(
  "deal_contacts",
  {
    id: text("id").primaryKey(),
    dealId: text("deal_id")
      .notNull()
      .references(() => deals.id, { onDelete: "cascade" }),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    /** The lead they arrived on, when they came from one. */
    leadId: text("lead_id").references(() => leads.id, { onDelete: "set null" }),
    /** That lead's status before attaching, so detaching restores it exactly. */
    leadPrevStatus: text("lead_prev_status"),
    /**
     * Exactly which activities the attach moved onto this deal, so detaching puts back those rows and only
     * those. A re-sweep would claw back work logged after the attach and strip the "Lead added" row the attach
     * wrote.
     */
    sweptActivityIds: jsonb("swept_activity_ids").$type<string[]>().notNull().default([]),
    addedBy: text("added_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("deal_contacts_deal_contact_key").on(t.dealId, t.contactId),
    // A lead belongs to one opportunity at a time.
    uniqueIndex("deal_contacts_lead_key").on(t.leadId).where(sql`${t.leadId} IS NOT NULL`),
    index("deal_contacts_contact_idx").on(t.contactId),
  ],
);
