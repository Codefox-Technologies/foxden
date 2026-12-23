import { productWorkspaceProfile } from "@codefox/shared/contracts/workspace-profile.ts";
import { productPeopleProfiles } from "@codefox/shared/contracts/people-profile.ts";
import { env } from "@/lib/config/env";

/**
 * The operator name on Settings (`instance_settings.org_name`) is a different thing and wins where it is set: it
 * names who operates the forms in a respondent's disclosure, which can be a legal name.
 */
const profile = productWorkspaceProfile("pampas", env);
export const { workspaceSetInAdmin, serverSetupUrl, workspaceBrand } = profile;
const { workspaceName } = profile;

export const { accountFace } = productPeopleProfiles("pampas", env);

export function orgName(): string {
  return workspaceName(env().ORG_NAME);
}
