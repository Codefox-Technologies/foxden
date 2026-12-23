import "server-only";
import { cache } from "react";
import { operatorDoorName } from "@codefox/shared/auth/sign-in-methods.ts";
import { db } from "@/db/client";
import { markForDomain } from "@/modules/brand-kit/service";
import { overCompanyBrand } from "@codefox/shared/contracts/workspace-profile.ts";
import { workspaceProfile } from "@/modules/access/workspace-profile";
import { listBrands } from "@/modules/brands/service";
import { portalAccent, portalColour } from "@/modules/portal/accent";

/**
 * The portal must never carry the vendor's name. Three of its screens run before any partner is known, so
 * the instance answers, the same on every screen: the company's name from Admin where connected, else the
 * oldest brand's (`brands` are sending identities of one company). Null only where there is no brand row,
 * and `PortalWordmark` then names the room.
 */
export const portalOwnerName = cache(async (): Promise<string | null> => {
  const fromAdmin = await companyNameFromAdmin();
  if (fromAdmin) return fromAdmin;
  const [oldest] = await listBrands(db);
  return oldest?.name ?? null;
});

/**
 * A customer's own install never says "Continue with Codefox": the name Admin holds, else the oldest
 * brand's, else the door's own.
 */
export const signInName = cache(async (): Promise<string> => operatorDoorName(await portalOwnerName()));

/** Null when Admin is not connected or has not answered. */
const companyNameFromAdmin = cache(async (): Promise<string | null> => (await workspaceProfile())?.name ?? null);

/**
 * Shown instead of Fennec's fox. Where the brand has none, the company's logo from Admin
 * (`overCompanyBrand`). Null shows the fox.
 */
export const portalOwnerLogo = cache(async (): Promise<string | null> => {
  const [[oldest], profile] = await Promise.all([listBrands(db), workspaceProfile()]);
  return overCompanyBrand({ logoUrl: oldest?.logoUrl }, profile?.brand ?? null).logoUrl;
});

/**
 * For the portal's browser tab: the brand kit of the company whose website is on the domain the instance
 * sends its mail from. A data: URI, or null, and the tab then shows the browser's own blank icon.
 */
export const portalOwnerMark = cache(async (): Promise<string | null> => {
  const [oldest] = await listBrands(db);
  const domain = oldest?.fromEmail?.split("@")[1];
  return domain ? markForDomain(domain) : null;
});

/**
 * The brand's colour where it reads at AA on the portal's surfaces (`modules/portal/accent.ts`), else the
 * company's colour from Admin on the same terms, else null and the accent stays Fennec's.
 */
export const portalOwnerAccent = cache(async (): Promise<string | null> => {
  const [[oldest], profile] = await Promise.all([listBrands(db), workspaceProfile()]);
  const own = await portalColour(oldest);
  return portalAccent(overCompanyBrand({ accent: own.used ? own.colour : null }, profile?.brand ?? null).accent);
});
