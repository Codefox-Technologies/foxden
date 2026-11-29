import { productWorkspaceProfile } from "@codefox/shared/contracts/workspace-profile.ts";
import { productPeopleProfiles } from "@codefox/shared/contracts/people-profile.ts";
import { env } from "@/lib/config/env";

/**
 * What the organisation is called.
 *
 * Corsac is one organisation per instance, and its name is `ORG_NAME`, written at install. With Codefox Admin
 * connected the company's name is Admin's to set (its Company page), and Corsac follows it: a rename there reaches
 * every page, email and sign-in door here within about a minute, with no restart. Running alone, or until Admin has
 * answered, the name is `ORG_NAME` as it always was.
 *
 * Never waits and never throws: the shared reader answers from memory and refreshes behind the caller, so Admin is
 * not on any request's path. The seal's self-made certificate (`lib/seal/certs.ts`) follows the name too, by renewal:
 * a rename retires it and a new one carries the new name ({@link settledOrgName}).
 */
export const { workspaceSetInAdmin, workspaceAdminUrl, serverSetupUrl, workspaceName, workspaceBrand, workspaceProfile } = productWorkspaceProfile("corsac", env);

/**
 * Each person's name and photo as Codefox Admin holds them, read the same way: the rail's account block shows
 * Admin's name and photo over the product's own and leads to Admin's profile page. Alone, the own name and no photo.
 */
export const { accountFace } = productPeopleProfiles("corsac", env);

export function orgName(): string {
  return workspaceName(env().ORG_NAME);
}

/**
 * The company's name where a provisional answer would do harm: Admin's once it has answered, null until it has
 * (connected), and `ORG_NAME` running alone. The seal certificate is renewed on a change of it, so the install name a
 * process falls back to before Admin answers never mints a certificate of its own.
 */
export function settledOrgName(): string | null {
  return workspaceSetInAdmin() ? workspaceName("") || null : env().ORG_NAME;
}
