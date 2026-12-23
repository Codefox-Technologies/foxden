/** Nothing is written to `brands`: disconnecting Admin gives Library back exactly what it had. */
import { overCompanyBrand, type WorkspaceBrand } from "@codefox/shared/contracts/workspace-profile.ts";
import { checkLogo, logoDataUrl } from "@codefox/shared/files/logo.ts";
import type { Paper } from "@/lib/db/schema";
import { LOGO_TYPES, type Brand } from "./brand";

export interface BrandOverCompany {
  /** `#rrggbb`: Library's own where set, else the company's, else null (Library's own accent). */
  accent: string | null;
  /** Where the company's logo is served, only while Library has no logo of its own; else null. */
  companyLogoUrl: string | null;
  /** Library's own paper where set, else the company's, else A4. */
  paper: Paper;
  /** Which fields the company's brand supplies: what Settings, Company marks "Set in Foxden Admin". */
  fromCompany: { accent: boolean; logo: boolean; paper: boolean };
}

/** Pure: Library's own accent, logo and paper over the company's, field by field. */
export function overCompany(own: Pick<Brand, "accent" | "logo" | "paper">, company: WorkspaceBrand | null): BrandOverCompany {
  const layered = overCompanyBrand({ accent: own.accent, paper: own.paper }, company);
  const companyLogoUrl = own.logo ? null : (company?.logoUrl ?? null);
  const paper = (layered.paper as Paper | null) ?? "A4";
  return {
    accent: layered.accent,
    companyLogoUrl,
    paper,
    fromCompany: { accent: !own.accent && layered.accent !== null, logo: companyLogoUrl !== null, paper: !own.paper && layered.paper !== null },
  };
}

const COMPANY_LOGO_TIMEOUT_MS = 5_000;

/**
 * A `data:` URL, since the renderer fetches nothing. Only Admin's own logo route, asked without following
 * a redirect, and read by its bytes.
 */
export async function companyLogoDataUrl(url: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  try {
    const res = await fetchImpl(url, { redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(COMPANY_LOGO_TIMEOUT_MS) });
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    const checked = checkLogo(bytes, { types: LOGO_TYPES });
    return checked.ok ? logoDataUrl(bytes, checked.type) : null;
  } catch {
    return null;
  }
}
