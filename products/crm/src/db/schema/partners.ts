import { bigint, boolean, date, index, integer, jsonb, numeric, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { brands, companies, contacts } from "./crm";
import { partnerLeads } from "./partner-leads";
import { partnerStatus } from "./enums";

/**
 * Partners — the converted form of a Potential Partnership Lead (Bastian). Its own
 * table rather than a `deals` row: a partnership is not a sales opportunity (no
 * pipeline / stage / forecast value), so keeping it separate keeps the sales
 * pipeline clean. Captures the terms Bastian asked for: the nature of the
 * partnership, a signed-agreement record, and a commission percentage — with the
 * contact + company reused from the CRM.
 */
export const partners = pgTable(
  "partners",
  {
    id: text("id").primaryKey(),
    // The partner lead this was converted from (nullable — the lead may be deleted).
    partnerLeadId: text("partner_lead_id").references(() => partnerLeads.id, {
      onDelete: "set null",
    }),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    companyId: text("company_id").references(() => companies.id, { onDelete: "set null" }),
    brandId: text("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    ownerId: text("owner_id").references(() => users.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    // Only `referral` partners introduce business (Bastian #4) — the referral
    // attribution + payout surfaces gate on this. Every existing partner is one.
    kind: text("kind").notNull().default("referral"),
    // Description of the nature of the partnership (carried over from the lead).
    partnershipNature: text("partnership_nature"),
    // Commission percentage 0.00–100.00 — numeric (string at the boundary) to avoid
    // float rounding drift.
    commissionPct: numeric("commission_pct", { precision: 5, scale: 2 }),
    // How the partner is paid (PART-12): a share agreed on each deal
    // (above, as every partner before 0211), or a fixed amount per won deal in
    // its own currency. A check (0211) keeps a fixed partner from having no amount.
    commissionKind: text("commission_kind").$type<"share" | "fixed">().notNull().default("share"),
    commissionFixedCentimes: bigint("commission_fixed_centimes", { mode: "bigint" }),
    commissionFixedCurrency: text("commission_fixed_currency"),
    // The signed agreement between the parties: whether it's in place, when, and where.
    agreementSigned: boolean("agreement_signed").notNull().default(false),
    agreementSignedAt: date("agreement_signed_at"),
    agreementUrl: text("agreement_url"),
    agreementNotes: text("agreement_notes"),
    // The signed agreement can also be an uploaded FILE, not only the external
    // `agreement_url` link — the two coexist (a Drive link OR a stored copy).
    // Mirrors proposals (0024): the on-disk name is generated
    // (`agreement_stored_name`) and a filesystem path is NEVER built from user
    // input, only from that. Name/type/size are display-only. Files share the
    // proposals uploads volume (PROPOSALS_DIR).
    agreementFileName: text("agreement_file_name"),
    agreementStoredName: text("agreement_stored_name"),
    agreementContentType: text("agreement_content_type"),
    agreementSizeBytes: integer("agreement_size_bytes"),
    location: text("location"),
    // Payment profile (referral scheme): when the relationship began, and how the
    // partner is paid. Email/phone are NOT here — they read through the contact.
    startDate: date("start_date"),
    paymentReference: text("payment_reference"),
    paymentNotes: text("payment_notes"),
    status: partnerStatus("status").notNull().default("pending"),
    notes: text("notes"),
    // The team's own fields (0200, PART-09), keyed as on leads and companies (modules/custom-fields).
    customFields: jsonb("custom_fields").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("partners_contact_idx").on(t.contactId),
    index("partners_company_idx").on(t.companyId),
    index("partners_owner_idx").on(t.ownerId),
    index("partners_status_idx").on(t.status),
    index("partners_brand_idx").on(t.brandId),
    // One Partner per (contact, brand): enforced in the service (createPartner /
    // convertPartnerLead / MCP) and by a DB unique index — partners_contact_brand_uq
    // — added in migration 0055 conditionally (only when the table is already
    // clean, so an existing prod duplicate with payouts is never destroyed).
  ],
);
