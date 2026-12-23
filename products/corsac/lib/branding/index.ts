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
 * Never applied to the sealed PDF or its certificate: they are evidence, and their look is part of what a
 * verifier compares. Instance-wide, because Corsac is one organisation per instance.
 */

export { brandStyle, type OrgBranding } from "./types";

const BRAND_NAME_MAX = 80;
const BRAND_FOOTER_MAX = 200;

export const LOGO_ROUTE = "/api/brand/logo";

type Row = typeof instanceSettings.$inferSelect;

/** Null when nothing is set. */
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

function logoVersion(key: string): string {
  return key.replace(/^branding\/logo-/, "").slice(0, 16);
}

/**
 * Corsac's own value where set, else the company's from Admin, else nothing. Never creates the settings row,
 * so it is safe inside any transaction. The company's brand comes from memory: Admin is on no request's path.
 */
export async function getBranding(dbx: DbOrTx): Promise<OrgBranding | null> {
  const [row] = await dbx.select().from(instanceSettings).where(eq(instanceSettings.id, "default"));
  // Waits only while memory is empty, so the first page or email after a restart already carries the company's
  // brand.
  const profile = await workspaceProfile();
  return overCompany(brandingFromRow(row), profile?.brand ?? null, profile?.name ?? null);
}

/**
 * The company's colour goes through the same contrast gate as one typed here; one the gate refuses is left
 * out. The company's name is used only while Admin has a brand for it.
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

interface BrandingInput {
  name?: string | null;
  accent?: string | null;
  supportEmail?: string | null;
  footer?: string | null;
  /** undefined keeps the current one. */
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
 * Everything is checked before the first write, so a refused save leaves the previous branding intact. A blank
 * field clears it. The message of `InvalidSettingsError` is safe to show.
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
    // Content-addressed: the same logo twice is the same object.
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
