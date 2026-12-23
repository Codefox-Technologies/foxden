import { productWorkspaceProfile } from "@codefox/shared/contracts/workspace-profile.ts";
import { productPeopleProfiles } from "@codefox/shared/contracts/people-profile.ts";
import { env } from "@/lib/config/env";

/**
 * Admin's name while it is connected, else `ORG_NAME`. Never waits and never throws: it answers from memory,
 * so Admin is not on any request's path.
 */
const profile = productWorkspaceProfile("corsac", env);
const { workspaceSetInAdmin, workspaceName } = profile;
export const { workspaceAdminUrl, serverSetupUrl, workspaceProfile } = profile;

/** Read the same way. Alone, the product's own name and no photo. */
export const { accountFace } = productPeopleProfiles("corsac", env);

export function orgName(): string {
  return workspaceName(env().ORG_NAME);
}

/**
 * For where a provisional answer would do harm: null, while connected, until Admin has answered. The seal
 * certificate is renewed when the name changes, so the install name must never mint one meanwhile.
 */
export function settledOrgName(): string | null {
  return workspaceSetInAdmin() ? workspaceName("") || null : env().ORG_NAME;
}
