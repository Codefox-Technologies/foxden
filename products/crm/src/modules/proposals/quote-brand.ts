import { asc } from "drizzle-orm";
import { overCompanyBrand, type WorkspaceBrand, type WorkspaceProfile } from "@codefox/shared/contracts/workspace-profile.ts";
import { checkLogo } from "@codefox/shared/files/logo.ts";
import type { Paper } from "@codefox/shared/render/client";
import type { DbOrTx } from "@/db/client";
import { brands } from "@/db/schema";
import { workspaceProfile } from "@/modules/access/workspace-profile";

/**
 * Field by field: the seller's (the brand of the deal's pipeline), else the company's from Admin, else
 * Fennec's own look. Nothing is written to `brands`, so disconnecting Admin gives every quote back what it
 * had. The oldest brand is the company itself, so with Admin connected it takes Admin's name
 * (`getSendingBrand`). A brand has no accent or paper size of its own.
 */
export interface QuoteLook {
  name: string | null;
  /** An https link, or null. Fetched through the brand kit's guard (`fetchQuoteLogo`). */
  sellerLogoUrl: string | null;
  /** Admin's logo route, only while the seller brand has no logo of its own; else null. */
  companyLogoUrl: string | null;
  accent: string | null;
  paper: Paper | null;
}

export interface QuoteSeller {
  brandId: string | null;
  brandName: string | null;
  brandLogo: string | null;
}

/** `oldestBrandId` is the brand that is the company. */
export function layerQuoteLook(seller: QuoteSeller | null | undefined, company: Pick<WorkspaceProfile, "name" | "brand"> | null, oldestBrandId: string | null): QuoteLook {
  const brand: WorkspaceBrand | null = company?.brand ?? null;
  const isCompany = !!company && !!seller?.brandId && seller.brandId === oldestBrandId;
  const own = seller?.brandLogo?.trim() ? seller.brandLogo.trim() : null;
  const { accent } = overCompanyBrand({ accent: null }, brand);
  return {
    name: isCompany ? company.name : (seller?.brandName ?? null),
    sellerLogoUrl: own,
    companyLogoUrl: own ? null : (brand?.logoUrl ?? null),
    accent,
    paper: brand?.paper ?? null,
  };
}

/** The company's profile comes from memory, so Admin is on no request's path. */
export async function quoteLook(db: DbOrTx, seller: QuoteSeller | null | undefined): Promise<QuoteLook> {
  const [profile, [oldest]] = await Promise.all([
    workspaceProfile(),
    db.select({ id: brands.id }).from(brands).orderBy(asc(brands.createdAt)).limit(1),
  ]);
  return layerQuoteLook(seller, profile, oldest?.id ?? null);
}

const COMPANY_LOGO_TIMEOUT_MS = 5_000;

/**
 * Null prints no logo. The address is Admin's own logo route, asked without following a redirect, and the
 * answer is read by its bytes: a PNG, JPEG or WebP within the suite's logo cap, or it is dropped.
 */
export async function fetchCompanyLogo(url: string, fetchImpl: typeof fetch = fetch): Promise<{ bytes: Uint8Array; type: string } | null> {
  try {
    const res = await fetchImpl(url, { redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(COMPANY_LOGO_TIMEOUT_MS) });
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    const checked = checkLogo(bytes);
    return checked.ok ? { bytes, type: checked.type } : null;
  } catch {
    return null;
  }
}
