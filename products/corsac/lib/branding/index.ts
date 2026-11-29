import { eq } from "drizzle-orm";
import { z } from "zod/v3";
import { overCompanyBrand, type WorkspaceBrand } from "@codefox/shared/contracts/workspace-profile.ts";
import { workspaceProfile } from "@/lib/config/org";
import type { DbOrTx } from "@/lib/db/client";
import { instanceSettings } from "@/lib/db/schema";
import { getInstanceSettings, InvalidSettingsError } from "@/lib/settings";
import { deleteObject, ObjectExistsError, putObject } from "@/lib/storage";
import type { OrgBranding } from "./types";
import { assessAccent, InvalidAccentError } from "./contrast";
import { InvalidLogoError, validateLogo } from "./image";

/**
 * Per-organisation branding: what a counterparty sees on the signing page,
 * the verify page and the three signer emails.
 *
 * Where it lives: Corsac is one organisation per instance (`ORG_NAME`, one
 * `instance_settings` row, no tenant column on any table), so branding is
 * instance-wide columns on that row, not a table keyed by organisation. A
 * second tenant would need the whole product to grow a tenant first.
 *
 * Deliberately NOT applied: the sealed PDF and its certificate of completion.
 * They are evidence, and their look is part of what a verifier compares; the
 * org name already appears there from `ORG_NAME`. Branding is presentation
 * for the people being asked to sign, never part of the record.
 *
 * Nothing set means `getBranding` returns null and every surface renders
 * exactly as it did before this existed.
 */

export { brandStyle, type OrgBranding } from "./types";

export const BRAND_NAME_MAX = 80;
export const BRAND_FOOTER_MAX = 200;

export const LOGO_ROUTE = "/api/brand/logo";

type Row = typeof instanceSettings.$inferSelect;

/** Pure: row to public shape (null when nothing is set). */
export function brandingFromRow(row: Row | undefined): OrgBranding | null {
  if (!row) return null;
  const logoUrl =
    row.brandLogoKey && row.brandLogoType
      ? `${LOGO_ROUTE}?v=${encodeURIComponent(logoVersion(row.brandLogoKey))}`
      : null;
  const accentFill = row.brandAccent ? assessAccent(row.brandAccent).fill : null;
  const branding: OrgBranding = {
    name: row.brandName,
    logoUrl,
    accentFill,
    supportEmail: row.brandSupportEmail,
    footer: row.brandFooter,
  };
  return Object.values(branding).every((v) => v === null) ? null : branding;
}

/** `branding/logo-<sha256>.<ext>` to a short cache-busting token. */
function logoVersion(key: string): string {
  return key.replace(/^branding\/logo-/, "").slice(0, 16);
}

/**
 * What signers see: Corsac's own Branding where a field is set, else the company's brand from Codefox Admin,
 * else nothing. Read-only (never creates the settings row):
 * safe inside any transaction. The company's brand comes from memory, so Admin is on no request's path.
 */
export async function getBranding(dbx: DbOrTx): Promise<OrgBranding | null> {
  const [row] = await dbx.select().from(instanceSettings).where(eq(instanceSettings.id, "default"));
  // `workspaceProfile()` waits only while memory is empty (a fresh process), so the first signing page or email
  // after a restart already carries the company's brand instead of Corsac's own look.
  const profile = await workspaceProfile();
  return overCompany(brandingFromRow(row), profile?.brand ?? null, profile?.name ?? null);
}

/**
 * Pure: Corsac's own branding over the company's, field by field. The company's colour goes through the same
 * contrast gate as one typed here (`assessAccent`), so a pale brand colour is darkened for a button, never drawn
 * unreadable; one the gate refuses is left out. Corsac's own display name wins; blank, the company's name from
 * Admin heads the page and the mail (only while Admin has a brand for it, so a bare install is unchanged).
 */
export function overCompany(
  own: OrgBranding | null,
  company: WorkspaceBrand | null,
  companyName: string | null = null,
): OrgBranding | null {
  if (!company) return own;
  const mine = own ?? { name: null, logoUrl: null, accentFill: null, supportEmail: null, footer: null };
  const filled = overCompanyBrand({ logoUrl: mine.logoUrl, supportEmail: mine.supportEmail }, company);
  const branding: OrgBranding = { ...mine, ...filled, name: mine.name ?? companyName, accentFill: mine.accentFill ?? companyFill(company.accent) };
  return Object.values(branding).every((v) => v === null) ? null : branding;
}

function companyFill(accent: string | null): string | null {
  if (!accent) return null;
  try {
    return assessAccent(accent).fill;
  } catch {
    return null;
  }
}

export interface BrandingInput {
  name?: string | null;
  accent?: string | null;
  supportEmail?: string | null;
  footer?: string | null;
  /** New logo bytes; undefined keeps the current one. */
  logo?: Buffer;
  removeLogo?: boolean;
}

const blank = (v: string | null | undefined) => (v == null || v.trim() === "" ? null : v.trim());

const textSchema = z.object({
  name: z.string().max(BRAND_NAME_MAX, `Display name must be ${BRAND_NAME_MAX} characters or fewer`).nullable(),
  supportEmail: z.string().email("Support email must be an email address").max(254).nullable(),
  footer: z
    .string()
    .max(BRAND_FOOTER_MAX, `Footer line must be ${BRAND_FOOTER_MAX} characters or fewer`)
    .refine((s) => !/[\r\n]/.test(s), "Footer line must be a single line")
    .nullable(),
});

/**
 * Validate and save. Everything is checked before the first write (the
 * logo's bytes included), and the row changes in one update, so a refused
 * save leaves the previous branding intact. A blank field clears it.
 * Throws `InvalidSettingsError` with an admin-facing message.
 */
export async function saveBranding(dbx: DbOrTx, input: BrandingInput): Promise<void> {
  const text = textSchema.safeParse({
    name: blank(input.name),
    supportEmail: blank(input.supportEmail),
    footer: blank(input.footer),
  });
  if (!text.success) throw new InvalidSettingsError(text.error.issues[0]!.message);

  let accent: string | null = null;
  const rawAccent = blank(input.accent);
  if (rawAccent) {
    try {
      accent = assessAccent(rawAccent).accent;
    } catch (e) {
      if (e instanceof InvalidAccentError) throw new InvalidSettingsError(e.message);
      throw e;
    }
  }

  const current = await getInstanceSettings(dbx);
  let logo: { key: string | null; type: Row["brandLogoType"] } = {
    key: current.brandLogoKey,
    type: current.brandLogoType,
  };
  if (input.removeLogo) logo = { key: null, type: null };
  if (input.logo) {
    let valid;
    try {
      valid = validateLogo(input.logo);
    } catch (e) {
      if (e instanceof InvalidLogoError) throw new InvalidSettingsError(e.message);
      throw e;
    }
    // Content-addressed, so the same logo twice is the same object.
    const key = `branding/logo-${valid.sha256}.${valid.ext}`;
    try {
      await putObject(key, input.logo);
    } catch (e) {
      if (!(e instanceof ObjectExistsError)) throw e;
    }
    logo = { key, type: valid.type };
  }

  await dbx
    .update(instanceSettings)
    .set({
      brandName: text.data.name,
      brandAccent: accent,
      brandSupportEmail: text.data.supportEmail,
      brandFooter: text.data.footer,
      brandLogoKey: logo.key,
      brandLogoType: logo.type,
      updatedAt: new Date(),
    })
    .where(eq(instanceSettings.id, "default"));

  if (current.brandLogoKey && current.brandLogoKey !== logo.key) {
    await deleteObject(current.brandLogoKey).catch(() => {}); // orphan bytes are harmless; the row is the truth
  }
}
