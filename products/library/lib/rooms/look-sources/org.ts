/**
 * A room's look from the organisation's brand: Library's own (lib/render/brand.ts, Settings, Brand; 0020) over the
 * company's as Foxden Admin holds it (./company.ts), read at every view, so a brand changed in either place
 * reaches every room that follows it. Field by field: Library's own accent and logo win where set, and the
 * company's fill the rest (`overCompanyBrand`, the suite's one layering rule). The company's logo is never copied
 * in: it is drawn from the address the workspace profile gave, and from no other.
 * Nothing set in either place (no accent and no logo) is null: the room wears the plain look, "no brand set".
 */
import { overCompanyBrand, type WorkspaceBrand } from "@codefox/shared/contracts/workspace-profile.ts";
import { brandLogo, brandOf, type Brand } from "@/lib/render/brand";
import type { LookGiven, LookSourceModule } from "../look";
import { workspaceBrand } from "./company";

/** Pure: Library's own brand over the company's. Null when neither gives an accent or a logo. */
export function orgOverCompany(own: Pick<Brand, "accent" | "logo" | "name">, company: WorkspaceBrand | null): LookGiven | null {
  const { accent, logoUrl } = overCompanyBrand({ accent: own.accent, logoUrl: null }, company);
  // Library's own logo is bytes it keeps (served at `/r/<t>/logo`); with one set, the company's address is not used.
  const given: LookGiven = { accent, logo: own.logo, logoUrl: own.logo ? null : logoUrl, name: own.name || null };
  return given.accent || given.logo || given.logoUrl ? given : null;
}

export const orgLook: LookSourceModule = {
  async read(db, room) {
    return orgOverCompany(await brandOf(db, room.organisationId), workspaceBrand());
  },
  // Only Library's own logo has bytes here: the company's is served by Admin, at the address its profile gave.
  logo: (db, room) => brandLogo(db, room.organisationId),
};
