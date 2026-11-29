/**
 * The company's brand from Foxden Admin under Library's own: Library's
 * value where a manager set one on Settings, Brand, else the company's, else Library's own look. The layering is the
 * suite's one function (`overCompanyBrand`); this file is what Library's fields need around it.
 *
 * Two fields follow the company: the accent and the logo. The name on a PDF already falls back to the organisation's
 * name, and the paper size is always set here (A4 or Letter, never blank), so neither has anything to fall through.
 * Nothing is written to `brands`: disconnecting Admin gives Library back exactly what it had.
 */
import { overCompanyBrand, type WorkspaceBrand } from "@codefox/shared/contracts/workspace-profile.ts";
import { checkLogo, logoDataUrl } from "@codefox/shared/files/logo.ts";
import { LOGO_TYPES, type Brand } from "./brand";

export interface BrandOverCompany {
  /** `#rrggbb`: Library's own where set, else the company's, else null (Library's own accent). */
  accent: string | null;
  /** Where the company's logo is served, only while Library has no logo of its own; else null. */
  companyLogoUrl: string | null;
  /** Which fields the company's brand supplies: what Settings, Brand marks "Set in Foxden Admin". */
  fromCompany: { accent: boolean; logo: boolean };
}

/** Pure: Library's own accent and logo over the company's, field by field. */
export function overCompany(own: Pick<Brand, "accent" | "logo">, company: WorkspaceBrand | null): BrandOverCompany {
  const { accent } = overCompanyBrand({ accent: own.accent }, company);
  const companyLogoUrl = own.logo ? null : (company?.logoUrl ?? null);
  return { accent, companyLogoUrl, fromCompany: { accent: !own.accent && accent !== null, logo: companyLogoUrl !== null } };
}

const COMPANY_LOGO_TIMEOUT_MS = 5_000;

/**
 * The company's logo as the `data:` URL a printed page carries (the renderer fetches nothing), or null: then the PDF
 * prints with no logo, as one from an organisation with none does. The address is Admin's own logo route (the
 * profile's reader keeps no other), asked without following a redirect, and what comes back is read by its bytes:
 * a PNG, JPEG or WebP within the suite's logo cap, or it is dropped.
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
