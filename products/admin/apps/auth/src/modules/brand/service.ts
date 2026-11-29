import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import type { WorkspaceBrand } from "@codefox/shared/contracts/workspace-profile.ts";
import { env } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { BRAND_LOGO_TYPES, BRAND_PAPERS, orgBrand, orgs } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";

/**
 * The company's brand: logo, accent, paper size and support address, set once on Company & sign-in and worn by
 * every connected product wherever it has no brand of its own (decision 3 of the settings ruling).
 *
 * What is checked here is checked again by the table's constraints (0042). The reason is downstream: a product
 * writes the accent into a stylesheet and an email's inline styles, and fetches the logo into a printed page, so
 * neither is trusted because somebody typed it. The logo's type is read from the file's own first bytes, never
 * from the name or the type the browser sent; SVG is refused outright, because an SVG can carry script.
 */

export const LOGO_MAX_BYTES = 256 * 1024;
export const LOGO_ROUTE = "/api/brand/logo";

export type BrandPaper = (typeof BRAND_PAPERS)[number];
export type BrandLogoType = (typeof BRAND_LOGO_TYPES)[number];

/** A refusal the form shows as it is. */
export class BrandRefused extends Error {
  constructor(
    public readonly code: "bad_accent" | "bad_paper" | "bad_support_email" | "bad_logo" | "logo_too_large" | "org_not_found",
    message: string,
  ) {
    super(message);
    this.name = "BrandRefused";
  }
}

export interface OrgBrand {
  accent: string | null;
  paper: BrandPaper | null;
  supportEmail: string | null;
  /** The logo's facts, never its bytes: the page and the profile need only these. */
  logo: { type: BrandLogoType; sha256: string } | null;
}

const EMPTY: OrgBrand = { accent: null, paper: null, supportEmail: null, logo: null };

export async function getOrgBrand(db: DbOrTx, orgId: string): Promise<OrgBrand> {
  const [row] = await db
    .select({ accent: orgBrand.accent, paper: orgBrand.paper, supportEmail: orgBrand.supportEmail, logoType: orgBrand.logoType, logoSha256: orgBrand.logoSha256 })
    .from(orgBrand)
    .where(eq(orgBrand.orgId, orgId))
    .limit(1);
  if (!row) return EMPTY;
  return {
    accent: row.accent,
    paper: row.paper,
    supportEmail: row.supportEmail,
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

/** Where a product, an email client or a browser fetches the logo. The `v` changes with the image, so it caches. */
export function logoUrl(sha256: string, origin: string = env().APP_ORIGIN): string {
  return `${origin.replace(/\/+$/, "")}${LOGO_ROUTE}?v=${sha256.slice(0, 16)}`;
}

/** The brand as the workspace profile carries it. Null when nothing is set, so a product keeps its own look. */
export function brandForProfile(brand: OrgBrand, origin?: string): WorkspaceBrand | null {
  if (!brand.accent && !brand.paper && !brand.supportEmail && !brand.logo) return null;
  return {
    accent: brand.accent,
    paper: brand.paper,
    supportEmail: brand.supportEmail,
    logoUrl: brand.logo ? logoUrl(brand.logo.sha256, origin) : null,
  };
}

export interface SaveBrandInput {
  /** `undefined` leaves a field as it is; null or blank clears it. */
  accent?: string | null;
  paper?: string | null;
  supportEmail?: string | null;
  /** New logo bytes. `undefined` keeps the current one. */
  logo?: Uint8Array;
  removeLogo?: boolean;
  actorIdentityId: string | null;
}

const ACCENT = /^#[0-9a-f]{6}$/;
const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
const blank = (value: string | null | undefined): string | null => (value == null || value.trim() === "" ? null : value.trim());

/** PNG, JPEG or WebP, by the file's own signature. Anything else (SVG, GIF, an HTML file named logo.png) is null. */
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
    if (email !== null && (email.length > 254 || !EMAIL.test(email))) throw new BrandRefused("bad_support_email", "Enter the support address as an email address, like help@example.com.");
    patch.supportEmail = email;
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

    // Facts only: the logo is recorded as its hash, never its bytes.
    const facts = (brand: OrgBrand) => ({ accent: brand.accent, paper: brand.paper, supportEmail: brand.supportEmail, logo: brand.logo?.sha256 ?? null });
    await writeAudit(tx, { actorIdentityId: input.actorIdentityId, action: "org.brand_updated", entityType: "org", entityId: orgId, before: facts(before), after: facts(after) });
    return after;
  });
}
