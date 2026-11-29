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
 * The name of the company running this instance, for the Partner Portal.
 *
 * The portal is the one surface in Fennec that somebody OUTSIDE the company is
 * invited to, so it is the one surface that must not carry the vendor's name.
 * It has no brand of its own to carry instead: a partner arrives from an email,
 * and three of the six portal screens — sign-in, set-password, forgot-password
 * — run before any partner is known, so there is no `partners.brand_id` to read.
 * The instance answers instead, and it answers the same way on every screen: a
 * portal that called itself one thing at sign-in and another once you were
 * through would be worse than one that is merely coarse.
 *
 * `brands` is a list of SENDING identities — a company name, a from-address and
 * a display label — so several rows mean several ways for one company to sign
 * its mail, not several companies. The oldest is the one the instance was set
 * up with, and picking it is not a new convention: the template editor already
 * defaults to `brands` ordered by `created_at` and takes the first.
 *
 * With Codefox Admin connected the company's name is Admin's (`companyNameFromAdmin`), as on every other
 * product: the oldest brand's name is what the installer wrote from SEED_ORG_NAME, a placeholder until the
 * company is named in Admin. The brand's name stays underneath for an instance running alone.
 *
 * Null only where there is no brand row at all. Such an instance has no
 * pipelines and no partners either — both columns are NOT NULL against this
 * table — so nobody can have reached the portal, and `PortalWordmark` falls
 * back to naming the room rather than inventing a company.
 */
export const portalOwnerName = cache(async (): Promise<string | null> => {
  const fromAdmin = await companyNameFromAdmin();
  if (fromAdmin) return fromAdmin;
  const [oldest] = await listBrands(db);
  return oldest?.name ?? null;
});

/**
 * The same company's name on the "Continue with …" sign-in door: with
 * Codefox Admin in charge, the button names the company running this instance,
 * so a customer's own install never says "Continue with Codefox": the name
 * Admin holds for the company, else the oldest brand's. With neither it names
 * the door itself.
 */
export const signInName = cache(async (): Promise<string> => operatorDoorName(await portalOwnerName()));

/**
 * The company's name as Codefox Admin holds it, or null when Admin is not connected or has not answered. With
 * Admin connected the company's name is set there, once for every product; the sign-in door and the portal show
 * it (Settings has no Company page then).
 */
export const companyNameFromAdmin = cache(async (): Promise<string | null> => (await workspaceProfile())?.name ?? null);

/**
 * The same brand's logo, which the sign-in screen shows instead of Fennec's fox
 * (PART-15, the configuration plan's Day 6): set from a partner's Portal access
 * card, the quote's seller pencil or update_brand logoUrl. Where the brand has none, the company's logo from
 * Admin (`overCompanyBrand`). Null shows the fox.
 */
export const portalOwnerLogo = cache(async (): Promise<string | null> => {
  const [[oldest], profile] = await Promise.all([listBrands(db), workspaceProfile()]);
  return overCompanyBrand({ logoUrl: oldest?.logoUrl }, profile?.brand ?? null).logoUrl;
});

/**
 * The same company's square mark, for the portal's browser tab: the brand kit
 * of the company whose website is on the domain the instance sends its mail
 * from (the oldest brand's from-address, as above). A data: URI, or null when
 * the brand has no from-address or that company's site gave no usable mark, and
 * the tab then shows the browser's own blank icon, as it always did.
 */
export const portalOwnerMark = cache(async (): Promise<string | null> => {
  const [oldest] = await listBrands(db);
  const domain = oldest?.fromEmail?.split("@")[1];
  return domain ? markForDomain(domain) : null;
});

/**
 * The colour the portal wears instead of Fennec's accent (PART-15): the same
 * brand's colour where it reads at AA on the portal's surfaces
 * (`modules/portal/accent.ts`), else the company's colour from Admin on the same terms, else null and the
 * accent stays Fennec's.
 */
export const portalOwnerAccent = cache(async (): Promise<string | null> => {
  const [[oldest], profile] = await Promise.all([listBrands(db), workspaceProfile()]);
  const own = await portalColour(oldest);
  return portalAccent(overCompanyBrand({ accent: own.used ? own.colour : null }, profile?.brand ?? null).accent);
});
