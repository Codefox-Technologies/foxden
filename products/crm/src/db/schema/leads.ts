import { boolean, index, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { brands, companies, contacts, deals } from "./crm";
import { contactSource } from "./enums";
import { STAGE_KEY } from "@/modules/leads/stage-roles";

/** The pre-pipeline bucket: it keeps un-triaged inbound out of the deals pipeline. */
export const leads = pgTable(
  "leads",
  {
    id: text("id").primaryKey(),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    companyId: text("company_id").references(() => companies.id, { onDelete: "set null" }),
    brandId: text("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    source: contactSource("source").notNull().default("website"),
    sourceDetail: text("source_detail"),
    // Text-backed, validated in the app (leads/service LEAD_SOURCES).
    leadSource: text("lead_source"),
    vertical: text("vertical"),
    companySize: text("company_size"),
    // Free text. Each record names its own region rather than inheriting one.
    location: text("location"),
    message: text("message"),
    // Which partner introduced this enquiry. Plain text; FK and ON DELETE RESTRICT in the migration (see
    // companies.partnerId).
    partnerId: text("partner_id"),
    // Two sources disagree about who introduced this, or a partner submission landed on an existing record.
    // Surfaced, never resolved silently: it is a commercial decision with money attached. Mirrors
    // `deals.partner_attribution_conflict`.
    partnerAttributionConflict: boolean("partner_attribution_conflict").notNull().default(false),
    ownerId: text("owner_id").references(() => users.id, { onDelete: "set null" }),
    /** A key of the lead stage list (migration 0146), held to it by a foreign key. */
    status: text("status").notNull().default(STAGE_KEY.start),
    // Set when the lead is qualified into a deal.
    qualifiedDealId: text("qualified_deal_id").references(() => deals.id, { onDelete: "set null" }),
    disqualifiedReason: text("disqualified_reason"),
    // For the "why we lose leads" report.
    disqualifiedReasonCode: text("disqualified_reason_code"),
    // The furthest milestone step the lead had reached when it was disqualified, from its own rows in the
    // milestone log and never typed (migration 0096). Null when it had reached none.
    droppedAfterStep: text("dropped_after_step"),
    qualifiedAt: timestamp("qualified_at", { withTimezone: true }),
    disqualifiedAt: timestamp("disqualified_at", { withTimezone: true }),
    // Set once, on first entry: working stages go both ways, so a lead that bounces back and forward must not
    // re-stamp. Drives "Meetings Sat".
    discoveryCompletedAt: timestamp("discovery_completed_at", { withTimezone: true }),
    decisionActorId: text("decision_actor_id").references(() => users.id, { onDelete: "set null" }),
    // Flagged by an admin (migration 0091). Its company's flag counts too, at read time (see
    // modules/test-records).
    isTest: boolean("is_test").notNull().default(false),
    // Keyed by each field's key (migration 0116; modules/custom-fields). Always an object; {} is no values.
    customFields: jsonb("custom_fields").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("leads_status_idx").on(t.status),
    index("leads_owner_idx").on(t.ownerId),
    index("leads_contact_idx").on(t.contactId),
    index("leads_brand_status_idx").on(t.brandId, t.status),
    index("leads_partner_idx").on(t.partnerId),
    index("leads_discovery_completed_idx").on(t.discoveryCompletedAt),
    index("leads_qualified_deal_idx").on(t.qualifiedDealId),
  ],
);
