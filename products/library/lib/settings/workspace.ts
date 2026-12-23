import { productPeopleProfiles } from "@codefox/shared/contracts/people-profile.ts";
import { productWorkspaceProfile } from "@codefox/shared/contracts/workspace-profile.ts";
import { env } from "@/lib/config/env";

/** Kept in memory, so Admin is on no request's path. Every answer is null while Admin is not connected. */
export const { serverSetupUrl, workspaceAdminUrl, workspaceProfile, workspaceName } = productWorkspaceProfile("library", env);

export const { accountFace, personProfile, profileUrl } = productPeopleProfiles("library", env);

/** Only the suite's Owner: anyone else who manages Library would land on Admin's sign-in. */
export async function opensAdmin(user: { email: string; name?: string | null }): Promise<boolean> {
  return (await accountFace(user)).owner === true;
}
