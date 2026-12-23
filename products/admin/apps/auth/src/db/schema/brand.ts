import { customType, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { orgs } from "./identity";

/**
 * The logo's bytes live in the row (256 KB at most). Every column the service validates is also a constraint
 * in the migration, because the accent ends up inside CSS in other products.
 */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

export const BRAND_PAPERS = ["A4", "Letter"] as const;
export const BRAND_LOGO_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

export const orgBrand = pgTable("org_brand", {
  orgId: text("org_id")
    .primaryKey()
    .references(() => orgs.id, { onDelete: "cascade" }),
  accent: text("accent"),
  paper: text("paper").$type<(typeof BRAND_PAPERS)[number]>(),
  supportEmail: text("support_email"),
  postalAddress: text("postal_address"),
  /** An ISO country code and an IANA zone. */
  country: text("country"),
  timeZone: text("time_zone"),
  logo: bytea("logo"),
  logoType: text("logo_type").$type<(typeof BRAND_LOGO_TYPES)[number]>(),
  logoSha256: text("logo_sha256"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
