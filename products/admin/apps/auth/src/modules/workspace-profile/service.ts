import { eq } from "drizzle-orm";
import { buildWorkspaceProfile, type WorkspaceProfile } from "@codefox/shared/contracts/workspace-profile.ts";
import type { DbOrTx } from "@/db/client";
import { orgs } from "@/db/schema";
import { brandForProfile, getOrgBrand } from "@/modules/brand/service";

/**
 * The company's profile as every product reads it (`GET /api/feed/workspace`): the home organization's name,
 * email domain and brand, which an owner edits on Company & sign-in.
 *
 * It is the home organization's and nobody else's. The suite a company installs is one workspace, the home
 * organization is a database fact (`orgs_single_home`), and a product has no organization to ask about: it asks
 * as itself. A client organization on a server that still manages several is not what a product is called.
 *
 * Null when there is no home organization yet (a console nobody has bootstrapped), which the route answers 404.
 */
export async function readWorkspaceProfile(db: DbOrTx): Promise<WorkspaceProfile | null> {
  const [home] = await db.select({ id: orgs.id, name: orgs.name, domain: orgs.domain }).from(orgs).where(eq(orgs.kind, "home")).limit(1);
  if (!home) return null;
  // The company's brand rides with its name (`modules/brand/service.ts`); null when none is set.
  return buildWorkspaceProfile(home, brandForProfile(await getOrgBrand(db, home.id)));
}
