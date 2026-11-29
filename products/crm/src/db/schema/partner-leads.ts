import { boolean, index, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { brands, companies, contacts } from "./crm";
import { contactSource } from "./enums";

/**
 * Potential Partnership Leads (PPL) — Bastian's request. The partnership twin of
 * the inbound `leads` bucket: organisations that could partner with us and bring
 * business. Deliberately a separate table (not a flag on `leads`) so partner
 * leads never leak into the sales-lead funnel, its reports, or SLA queues. A rep
 * works one through `new → contacted`, then converts it into a Partner (the
 * `partners` table, added with the convert flow) or disqualifies it. Contact +
 * company detail is reused from `contacts` / `companies`.
 */
export const partnerLeads = pgTable(
  "partner_leads",
  {
    id: text("id").primaryKey(),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    companyId: text("company_id").references(() => companies.id, { onDelete: "set null" }),
    brandId: text("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    source: contactSource("source").notNull().default("manual"),
    sourceDetail: text("source_detail"),
    // Free-text description of the nature of the potential partnership (Bastian).
    partnershipNature: text("partnership_nature"),
    // Referral, delivery or technology (0112), as on a partner; carried onto the Partner on convert.
    kind: text("kind").notNull().default("referral"),
    // Region the partner is based in (free text) — consistent with every entity.
    location: text("location"),
    message: text("message"),
    ownerId: text("owner_id").references(() => users.id, { onDelete: "set null" }),
    status: text("status").notNull().default("new"),
    // The test-record flag (0112), as on leads, companies and opportunities.
    isTest: boolean("is_test").notNull().default(false),
    // Set on convert → the Partner this lead became (FK enforced in the DB; the
    // back-reference is left off the Drizzle model to avoid a partners↔partner_leads
    // import cycle — the `partners` side owns the modelled relation).
    convertedPartnerId: text("converted_partner_id"),
    disqualifiedReason: text("disqualified_reason"),
    // The team's own fields (0200, PART-09), keyed as on leads and companies (modules/custom-fields).
    customFields: jsonb("custom_fields").$type<Record<string, unknown>>().notNull().default({}),
    convertedAt: timestamp("converted_at", { withTimezone: true }),
    disqualifiedAt: timestamp("disqualified_at", { withTimezone: true }),
    decisionActorId: text("decision_actor_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("partner_leads_status_idx").on(t.status),
    index("partner_leads_owner_idx").on(t.ownerId),
    index("partner_leads_contact_idx").on(t.contactId),
    index("partner_leads_brand_status_idx").on(t.brandId, t.status),
  ],
);
