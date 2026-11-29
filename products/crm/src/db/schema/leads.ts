import { boolean, index, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { brands, companies, contacts, deals } from "./crm";
import { contactSource } from "./enums";
import { STAGE_KEY } from "@/modules/leads/stage-roles";

/**
 * Inbound leads — the pre-pipeline bucket. An inbound submission lands here as a
 * lead (status `new`) instead of a deal; a human then Qualifies it (creating a
 * deal, status `qualified`, `qualifiedDealId` set) or Disqualifies it. This is
 * the inbound twin of `acquisition_campaign_prospects` (outbound), and it keeps
 * un-triaged inbound out of the deals pipeline.
 */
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
    // Bastian's fields (#1): sales-tool provenance, industry vertical, company-size
    // band. Text-backed, validated in the app (see leads/service LEAD_SOURCES etc.).
    leadSource: text("lead_source"),
    vertical: text("vertical"),
    companySize: text("company_size"),
    // Bastian (go-live): country/region the record is based in — free text
    // ("Europe", "UK", "USA", "South Africa", …). Denormalized onto each entity
    // (lead/contact/company/deal) per the go-live spec so every record names its
    // own region rather than inheriting one.
    location: text("location"),
    message: text("message"),
    // Which partner introduced this specific enquiry (referral scheme). Plain
    // text; FK + ON DELETE RESTRICT in the migration (see companies.partnerId).
    partnerId: text("partner_id"),
    // Two sources disagree about who introduced this, or a partner submission
    // landed on a record that already existed (Phase 3, S-5). Surfaced, never
    // resolved silently — attribution on an existing record is a commercial
    // decision with money attached. Mirrors `deals.partner_attribution_conflict`.
    partnerAttributionConflict: boolean("partner_attribution_conflict").notNull().default(false),
    ownerId: text("owner_id").references(() => users.id, { onDelete: "set null" }),
    /** A key of the lead stage list (migration 0146: text, held to the list by a foreign key). */
    status: text("status").notNull().default(STAGE_KEY.start),
    // Set when the lead is qualified into a deal (mirrors acquisition converted_deal_id).
    qualifiedDealId: text("qualified_deal_id").references(() => deals.id, { onDelete: "set null" }),
    disqualifiedReason: text("disqualified_reason"),
    // Structured reason code (spam / not_a_fit / …) for the "why we lose leads" report.
    disqualifiedReasonCode: text("disqualified_reason_code"),
    // The furthest milestone step the lead had reached when it was
    // disqualified ("dropped out after discovery booked"), from its own rows in
    // the milestone log and never typed (migration 0096). Null when it had reached none.
    droppedAfterStep: text("dropped_after_step"),
    qualifiedAt: timestamp("qualified_at", { withTimezone: true }),
    disqualifiedAt: timestamp("disqualified_at", { withTimezone: true }),
    // First time this lead entered discovery_completed (a discovery sat). Set
    // once, on first entry — working stages are bidirectional, so a lead that
    // bounces back to discovery_booked and forward again must not re-stamp.
    // Drives the "Meetings Sat" reporting metric.
    discoveryCompletedAt: timestamp("discovery_completed_at", { withTimezone: true }),
    decisionActorId: text("decision_actor_id").references(() => users.id, { onDelete: "set null" }),
    // A test record, flagged by an admin (migration 0091). Its company's flag
    // counts too, at read time (see modules/test-records).
    isTest: boolean("is_test").notNull().default(false),
    // Custom field values, keyed by each field's key (migration 0116;
    // modules/custom-fields). Always an object; {} is no values.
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
