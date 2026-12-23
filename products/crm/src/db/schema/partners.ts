import { bigint, boolean, date, index, integer, jsonb, numeric, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { brands, companies, contacts } from "./crm";
import { partnerLeads } from "./partner-leads";
import { partnerStatus } from "./enums";

/**
 * Its own table rather than a `deals` row: a partnership is not a sales opportunity, so it stays out of
 * the pipeline and the forecast.
 */
export const partners = pgTable(
  "partners",
  {
    id: text("id").primaryKey(),
    // Nullable: the lead may be deleted.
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
    // Only `referral` partners introduce business: attribution and payouts gate on this.
    kind: text("kind").notNull().default("referral"),
    // Carried over from the lead.
    partnershipNature: text("partnership_nature"),
    // 0.00 to 100.00, numeric (a string at the boundary) to avoid float rounding drift.
    commissionPct: numeric("commission_pct", { precision: 5, scale: 2 }),
    // A share agreed on each deal, or a fixed amount per won deal in its own currency. A check (0211) keeps a
    // fixed partner from having no amount.
    commissionKind: text("commission_kind").$type<"share" | "fixed">().notNull().default("share"),
    commissionFixedCentimes: bigint("commission_fixed_centimes", { mode: "bigint" }),
    commissionFixedCurrency: text("commission_fixed_currency"),
    // Whether the signed agreement is in place, when, and where.
    agreementSigned: boolean("agreement_signed").notNull().default(false),
    agreementSignedAt: date("agreement_signed_at"),
    agreementUrl: text("agreement_url"),
    agreementNotes: text("agreement_notes"),
    // An uploaded copy, beside the external `agreement_url`. The on-disk name is generated
    // (`agreement_stored_name`), and a filesystem path is NEVER built from user input. Name, type and size are
    // display-only. Files share the proposals uploads volume.
    agreementFileName: text("agreement_file_name"),
    agreementStoredName: text("agreement_stored_name"),
    agreementContentType: text("agreement_content_type"),
    agreementSizeBytes: integer("agreement_size_bytes"),
    location: text("location"),
    // When the relationship began, and how the partner is paid. Email and phone are NOT here: they read
    // through the contact.
    startDate: date("start_date"),
    paymentReference: text("payment_reference"),
    paymentNotes: text("payment_notes"),
    status: partnerStatus("status").notNull().default("pending"),
    notes: text("notes"),
    // Keyed as on leads and companies (0200, modules/custom-fields).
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
    // One Partner per (contact, brand): enforced in the service and by the unique index
    // partners_contact_brand_uq, which migration 0055 adds only when the table is already clean.
  ],
);
