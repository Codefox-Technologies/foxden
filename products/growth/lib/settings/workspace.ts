import { productPeopleProfiles } from "@codefox/shared/contracts/people-profile.ts";
import { productWorkspaceProfile, type WorkspaceBrand } from "@codefox/shared/contracts/workspace-profile.ts";
import { env } from "@/lib/config/env";

/**
 * What Foxden Admin holds for the company and each person, answered from memory and refreshed behind the reader, so
 * Admin is on no request's path. Every answer is null while Admin is not connected. `workspaceName` and
 * `workspaceBrand` never wait; `workspaceProfile` waits only while this process has no answer yet.
 */
export const { serverSetupUrl, workspaceAdminUrl, workspaceBrand, workspaceName, workspaceProfile } = productWorkspaceProfile("growth", env);

/**
 * The company's accent and logo for work that can wait: a process that has not heard from Admin yet waits for its
 * first answer, at most two seconds, rather than freezing no colour into a journey's email for good.
 */
export async function companyBrand(): Promise<WorkspaceBrand | null> {
  return (await workspaceProfile())?.brand ?? null;
}

/**
 * False only while a connected Growth has not heard from Admin yet, when what it keeps itself (the postal address)
 * may not be what Admin would say.
 */
export async function adminAnswered(): Promise<boolean> {
  return workspaceAdminUrl() === null || (await workspaceProfile()) !== null;
}

/**
 * `accountFace` is the rail's account block, `profileUrl` Admin's profile page. Alone: Growth's own name, no photo
 * and no link.
 */
export const { accountFace, profileUrl, peopleRuntime } = productPeopleProfiles("growth", env);

/**
 * Whether this person can open Foxden Admin's console (the suite's Owner); anyone else would land on Admin's sign-in.
 * Alone, false.
 */
export async function opensAdmin(user: { email: string; name?: string | null }): Promise<boolean> {
  return (await accountFace(user)).owner === true;
}
