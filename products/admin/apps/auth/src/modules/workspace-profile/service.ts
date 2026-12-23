import { eq } from "drizzle-orm";
import { buildWorkspaceProfile, type WorkspaceProfile } from "@codefox/shared/contracts/workspace-profile.ts";
import type { DbOrTx } from "@/db/client";
import { orgs } from "@/db/schema";
import { brandForProfile, getOrgBrand } from "@/modules/brand/service";

/**
 * The home organization's profile and nobody else's: a product asks as itself and has no organization to name.
 * Null when there is no home organization yet, which the route answers 404.
 */
export async function readWorkspaceProfile(db: DbOrTx): Promise<WorkspaceProfile | null> {
  const [home] = await db.select({ id: orgs.id, name: orgs.name, domain: orgs.domain }).from(orgs).where(eq(orgs.kind, "home")).limit(1);
  if (!home) return null;
  // The company's brand rides with its name (`modules/brand/service.ts`); null when none is set.
  const brand = await getOrgBrand(db, home.id);
  return buildWorkspaceProfile({ ...home, postalAddress: brand.postalAddress, country: brand.country, timeZone: brand.timeZone }, brandForProfile(brand));
}
