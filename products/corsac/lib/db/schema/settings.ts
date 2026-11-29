import type { Visibility } from "@codefox/shared/access";
import { boolean, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { FilingKind } from "@codefox/shared/contracts/library-filing.ts";
import type { LibraryFilingFrom } from "../../library/filing-from";
import type { LibraryRoomDelivery } from "../../library/room-delivery";

// Single row (id = 'default'). Env-only values (ORG_NAME, BASE_URL,
// APP_SECRET) never live here — spec §4.
export const instanceSettings = pgTable("instance_settings", {
  id: text("id").primaryKey().default("default"),
  tsaUrls: jsonb("tsa_urls")
    .$type<string[]>()
    .notNull()
    .default(["http://timestamp.digicert.com", "https://timestamp.sectigo.com"]), // §6: default DigiCert, fallback Sectigo (0003), over https (0046)
  reminderCadenceDays: integer("reminder_cadence_days").notNull().default(3),
  reminderCap: integer("reminder_cap").notNull().default(5),
  retentionYears: integer("retention_years").notNull().default(7),
  registrationOpen: boolean("registration_open").notNull().default(false),
  // Where a new document starts on the sharing ladder (migration 0016).
  // Matches `documents.visibility`'s own default, so nothing an admin has not
  // touched behaves differently from every document that already exists.
  defaultSharing: text("default_sharing").notNull().default("admins").$type<Visibility>(),
  // Counterparty-facing branding (migration 0031). All NULL means the product
  // renders exactly as it did before; see lib/branding.
  brandName: text("brand_name"),
  brandLogoKey: text("brand_logo_key"),
  brandLogoType: text("brand_logo_type").$type<"image/png" | "image/jpeg">(),
  brandAccent: text("brand_accent"), // lower-case #rrggbb as entered; the derived fill is computed
  brandSupportEmail: text("brand_support_email"),
  brandFooter: text("brand_footer"),
  // Origins allowed to frame /sign/* (migration 0032). Empty denies framing.
  embedAllowedOrigins: jsonb("embed_allowed_origins").$type<string[]>().notNull().default([]),
  // "Signed documents in Vulpes rooms go to" (migration 0034, lib/library/room-delivery.ts).
  // The default keeps a signed document to its own recipients.
  libraryRoomDelivery: text("library_room_delivery").notNull().default("recipients").$type<LibraryRoomDelivery>(),
  // The kinds of document filed in Vulpes Library (migration 0035, lib/library/filing.ts). Empty files nothing.
  libraryFiling: text("library_filing").array().notNull().default([]).$type<FilingKind<"corsac">[]>(),
  // Which signed documents filing takes (migration 0043, lib/library/filing-from.ts). 'all' is what filing always
  // meant, so it is the default every existing row reads; a new install's own row says 'products'.
  libraryFilingFrom: text("library_filing_from").notNull().default("all").$type<LibraryFilingFrom>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sealCertificates = pgTable("seal_certificates", {
  id: text("id").primaryKey(),
  certificatePem: text("certificate_pem").notNull(),
  encryptedKeyPem: text("encrypted_key_pem").notNull(), // secretbox(APP_SECRET)
  fingerprintSha256: text("fingerprint_sha256").notNull().unique(),
  source: text("source").notNull(), // 'generated' | 'byo_p12'
  activeFrom: timestamp("active_from", { withTimezone: true }).notNull().defaultNow(),
  activeTo: timestamp("active_to", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
