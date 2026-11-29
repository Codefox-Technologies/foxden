import { productWorkspaceProfile } from "@codefox/shared/contracts/workspace-profile.ts";
import { productPeopleProfiles } from "@codefox/shared/contracts/people-profile.ts";
import { env } from "@/config/env";

/**
 * The company's profile as Codefox Admin holds it: its
 * name, email domain and brand, read with the feed pair Fennec already holds and kept in memory, so Admin is
 * never on a request path. Null whenever Admin is not connected, has not answered yet, or refused.
 *
 * Fennec's `brands` are a different thing and stay Fennec's: sending identities for quotes and mail, and the name
 * a partner sees on the portal. What follows Admin is the name of the company itself, on the sign-in door
 * (`lib/portal-brand.ts`); Settings > Company leads to Admin's own page while Admin is connected (`in-admin.ts`).
 */
export const { workspaceSetInAdmin, workspaceAdminUrl, serverSetupUrl, workspaceProfile, workspaceBrand } = productWorkspaceProfile("fennec", env);

/**
 * Each person's name and photo as Codefox Admin holds them, read the same way: the rail's account block shows
 * Admin's name and photo over Fennec's own and leads to Admin's profile page. Alone, Fennec's own name and no photo.
 */
export const { accountFace } = productPeopleProfiles("fennec", env);
