import { productPeopleProfiles } from "@codefox/shared/contracts/people-profile.ts";
import { productWorkspaceProfile } from "@codefox/shared/contracts/workspace-profile.ts";
import { env } from "@/lib/config/env";

/**
 * What the company is called on Cape's sign-in door.
 *
 * With Codefox Admin connected the company's name is Admin's to set (Company & sign-in), and the door follows it:
 * "Continue with <the company>". Running alone, or until Admin has answered, it is `ORG_NAME` as it always was.
 * Never waits and never throws; Admin is on no request's path.
 *
 * Deliberately not followed: the tenant made at first boot (`lib/auth/first-tenant.ts`) and the names Cape gives
 * the resources it creates at the telephony provider (`lib/provider`). Those are records made once, in Cape's
 * database and in the provider's account, and renaming a company must not rename them behind an operator's back.
 */
export const { workspaceSetInAdmin, workspaceAdminUrl, serverSetupUrl, workspaceName, workspaceBrand } = productWorkspaceProfile("cape", env);

/**
 * Each person's name and photo as Codefox Admin holds them: `accountFace` is the rail's account block, and
 * `profileUrl` is Admin's profile page. Alone, Cape's own name, no photo and no link.
 */
export const { accountFace } = productPeopleProfiles("cape", env);

export function orgName(): string {
  return workspaceName(env().ORG_NAME);
}
