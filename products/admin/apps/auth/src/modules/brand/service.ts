import { isEmailAddress } from "@codefox/shared/email/address.ts";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { POSTAL_ADDRESS_LINES, POSTAL_ADDRESS_MAX, postalAddressLines, type WorkspaceBrand } from "@codefox/shared/contracts/workspace-profile.ts";
import { isCountry } from "@codefox/shared/format/countries.ts";
import { isTimeZone } from "@codefox/shared/time/zone.ts";
import { env } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { BRAND_LOGO_TYPES, BRAND_PAPERS, orgBrand, orgs } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";

/**
 * A product writes the accent into stylesheets and fetches the logo into printed pages, so both are checked
 * here and again by the table's constraints. The logo's type is read from its first bytes, never the name or
 * the browser's type; SVG is refused outright, because it can carry script.
 */

export const LOGO_MAX_BYTES = 256 * 1024;
export const LOGO_ROUTE = "/api/brand/logo";

type BrandPaper = (typeof BRAND_PAPERS)[number];
type BrandLogoType = (typeof BRAND_LOGO_TYPES)[number];

export class BrandRefused extends Error {
  public readonly code: "bad_accent" | "bad_paper" | "bad_support_email" | "bad_postal_address" | "bad_country" | "bad_time_zone" | "bad_logo" | "logo_too_large" | "org_not_found";
  constructor(
    code: "bad_accent" | "bad_paper" | "bad_support_email" | "bad_postal_address" | "bad_country" | "bad_time_zone" | "bad_logo" | "logo_too_large" | "org_not_found",
    message: string,
  ) {
    super(message);
    this.code = code;
    this.name = "BrandRefused";
  }
}

export interface OrgBrand {
  accent: string | null;
  paper: BrandPaper | null;
  supportEmail: string | null;
  postalAddress: string | null;
  country: string | null;
  timeZone: string | null;
  /** The logo's facts, never its bytes. */
  logo: { type: BrandLogoType; sha256: string } | null;
}

const EMPTY: OrgBrand = { accent: null, paper: null, supportEmail: null, postalAddress: null, country: null, timeZone: null, logo: null };

export async function getOrgBrand(db: DbOrTx, orgId: string): Promise<OrgBrand> {
  const [row] = await db
    .select({ accent: orgBrand.accent, paper: orgBrand.paper, supportEmail: orgBrand.supportEmail, postalAddress: orgBrand.postalAddress, country: orgBrand.country, timeZone: orgBrand.timeZone, logoType: orgBrand.logoType, logoSha256: orgBrand.logoSha256 })
    .from(orgBrand)
    .where(eq(orgBrand.orgId, orgId))
    .limit(1);
  if (!row) return EMPTY;
  return {
    accent: row.accent,
    paper: row.paper,
    supportEmail: row.supportEmail,
    postalAddress: row.postalAddress,
    country: row.country,
    timeZone: row.timeZone,
    logo: row.logoType && row.logoSha256 ? { type: row.logoType, sha256: row.logoSha256 } : null,
  };
}

/** The home organization's logo, for the public route. Null when there is none. */
export async function getHomeLogo(db: DbOrTx): Promise<{ bytes: Buffer; type: BrandLogoType; sha256: string } | null> {
  const [row] = await db
    .select({ bytes: orgBrand.logo, type: orgBrand.logoType, sha256: orgBrand.logoSha256 })
    .from(orgBrand)
    .innerJoin(orgs, eq(orgs.id, orgBrand.orgId))
    .where(eq(orgs.kind, "home"))
    .limit(1);
  return row?.bytes && row.type && row.sha256 ? { bytes: row.bytes, type: row.type, sha256: row.sha256 } : null;
}

/** The `v` changes with the image, so it caches. */
export function logoUrl(sha256: string, origin: string = env().APP_ORIGIN): string {
  return `${origin.replace(/\/+$/, "")}${LOGO_ROUTE}?v=${sha256.slice(0, 16)}`;
}

/** Null when nothing is set, so a product keeps its own look. */
export function brandForProfile(brand: OrgBrand, origin?: string): WorkspaceBrand | null {
  if (!brand.accent && !brand.paper && !brand.supportEmail && !brand.logo) return null;
  return {
    accent: brand.accent,
    paper: brand.paper,
    supportEmail: brand.supportEmail,
    logoUrl: brand.logo ? logoUrl(brand.logo.sha256, origin) : null,
  };
}

interface SaveBrandInput {
  /** `undefined` leaves a field as it is; null or blank clears it. */
  accent?: string | null;
  paper?: string | null;
  supportEmail?: string | null;
  postalAddress?: string | null;
  country?: string | null;
  timeZone?: string | null;
  logo?: Uint8Array;
  removeLogo?: boolean;
  actorIdentityId: string | null;
}

const ACCENT = /^#[0-9a-f]{6}$/;
const blank = (value: string | null | undefined): string | null => (value == null || value.trim() === "" ? null : value.trim());

/** By the file's own signature. Anything else (SVG, GIF, an HTML file named logo.png) is null. */
export function sniffLogoType(bytes: Uint8Array): BrandLogoType | null {
  const at = (offset: number, ...expected: number[]) => expected.every((byte, i) => bytes[offset + i] === byte);
  if (bytes.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (bytes.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (bytes.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}

export async function saveOrgBrand(db: Db, orgId: string, input: SaveBrandInput): Promise<OrgBrand> {
  const patch: Partial<typeof orgBrand.$inferInsert> = {};

  if (input.accent !== undefined) {
    const accent = blank(input.accent)?.toLowerCase() ?? null;
    if (accent !== null && !ACCENT.test(accent)) throw new BrandRefused("bad_accent", "Enter the colour as # followed by six characters, each 0 to 9 or a to f.");
    patch.accent = accent;
  }
  if (input.paper !== undefined) {
    const paper = blank(input.paper);
    if (paper !== null && !(BRAND_PAPERS as readonly string[]).includes(paper)) throw new BrandRefused("bad_paper", "Choose A4 or Letter.");
    patch.paper = paper as BrandPaper | null;
  }
  if (input.supportEmail !== undefined) {
    const email = blank(input.supportEmail)?.toLowerCase() ?? null;
    if (email !== null && !isEmailAddress(email)) throw new BrandRefused("bad_support_email", "Enter the support address as an email address, like help@example.com.");
    patch.supportEmail = email;
  }
  if (input.postalAddress !== undefined) {
    const lines = postalAddressLines(input.postalAddress ?? "");
    if (lines.length > POSTAL_ADDRESS_LINES) throw new BrandRefused("bad_postal_address", `Keep the postal address to ${POSTAL_ADDRESS_LINES} lines or fewer.`);
    const address = lines.join("\n") || null;
    if (address !== null && address.length > POSTAL_ADDRESS_MAX) throw new BrandRefused("bad_postal_address", `Keep the postal address under ${POSTAL_ADDRESS_MAX} characters.`);
    patch.postalAddress = address;
  }
  if (input.country !== undefined) {
    const country = blank(input.country)?.toUpperCase() ?? null;
    if (country !== null && !isCountry(country)) throw new BrandRefused("bad_country", "Choose a country from the list, or give its two-letter code, like GB.");
    patch.country = country;
  }
  if (input.timeZone !== undefined) {
    const timeZone = blank(input.timeZone);
    if (timeZone !== null && !isTimeZone(timeZone)) throw new BrandRefused("bad_time_zone", "Choose a time zone from the list, like Europe/London.");
    patch.timeZone = timeZone;
  }
  if (input.logo !== undefined && input.logo.length > 0) {
    if (input.logo.length > LOGO_MAX_BYTES) throw new BrandRefused("logo_too_large", "The logo is larger than 256 KB. Use a smaller image.");
    const type = sniffLogoType(input.logo);
    if (!type) throw new BrandRefused("bad_logo", "The logo must be a PNG, JPEG or WebP image.");
    const bytes = Buffer.from(input.logo);
    Object.assign(patch, { logo: bytes, logoType: type, logoSha256: createHash("sha256").update(bytes).digest("hex") });
  } else if (input.removeLogo) {
    Object.assign(patch, { logo: null, logoType: null, logoSha256: null });
  }

  return db.transaction(async (tx) => {
    const [org] = await tx.select({ id: orgs.id }).from(orgs).where(eq(orgs.id, orgId)).limit(1);
    if (!org) throw new BrandRefused("org_not_found", `no organization ${orgId}`);
    const before = await getOrgBrand(tx, orgId);
    if (Object.keys(patch).length === 0) return before;

    await tx
      .insert(orgBrand)
      .values({ orgId, ...patch })
      .onConflictDoUpdate({ target: orgBrand.orgId, set: { ...patch, updatedAt: new Date() } });
    const after = await getOrgBrand(tx, orgId);

    // The logo is recorded as its hash, never its bytes.
    const facts = (brand: OrgBrand) => ({ accent: brand.accent, paper: brand.paper, supportEmail: brand.supportEmail, postalAddress: brand.postalAddress, country: brand.country, timeZone: brand.timeZone, logo: brand.logo?.sha256 ?? null });
    await writeAudit(tx, { actorIdentityId: input.actorIdentityId, action: "org.brand_updated", entityType: "org", entityId: orgId, before: facts(before), after: facts(after) });
    return after;
  });
}
