import { productWorkspaceProfile } from "@codefox/shared/contracts/workspace-profile.ts";
import { productPeopleProfiles } from "@codefox/shared/contracts/people-profile.ts";
import { env } from "@/lib/config/env";

/**
 * What the organisation is called.
 *
 * Pampas is one organisation per instance, and its name is `ORG_NAME`, written at install. With Codefox Admin
 * connected the company's name is Admin's to set (Company & sign-in), and Pampas follows it: a rename there reaches
 * every email, sign-in door and respondent disclosure here within about a minute, with no restart. Running alone,
 * or until Admin has answered, the name is `ORG_NAME` as it always was.
 *
 * Never waits and never throws: the shared reader answers from memory and refreshes behind the caller, so Admin is
 * not on any request's path.
 *
 * The operator name on Settings (`instance_settings.org_name`) is a different thing and still wins where it is set:
 * it names who operates the forms in a respondent's disclosure, which can be a legal name the company's everyday
 * name is not. Left empty, the disclosure uses this.
 */
export const { workspaceSetInAdmin, workspaceAdminUrl, serverSetupUrl, workspaceName, workspaceBrand } = productWorkspaceProfile("pampas", env);

/**
 * Each person's name and photo as Codefox Admin holds them, read the same way: the rail's account block shows
 * Admin's name and photo over the product's own and leads to Admin's profile page. Alone, the own name and no photo.
 */
export const { accountFace } = productPeopleProfiles("pampas", env);

export function orgName(): string {
  return workspaceName(env().ORG_NAME);
}
