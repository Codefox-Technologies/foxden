import { productPeopleProfiles } from "@codefox/shared/contracts/people-profile.ts";
import { productWorkspaceProfile } from "@codefox/shared/contracts/workspace-profile.ts";
import { env } from "@/lib/config/env";

/**
 * The company's name on the sign-in door: Admin's while connected, else `ORG_NAME`. Never waits and never throws. Deliberately not followed
 * by the tenant made at first boot and the resources Cape creates at the telephony provider: renaming a company must not rename those
 * behind an operator's back.
 */
export const { workspaceSetInAdmin, workspaceAdminUrl, serverSetupUrl, workspaceName, workspaceBrand, workspaceProfileNow } = productWorkspaceProfile("cape", env);

export const { accountFace } = productPeopleProfiles("cape", env);

export function orgName(): string {
  return workspaceName(env().ORG_NAME);
}
