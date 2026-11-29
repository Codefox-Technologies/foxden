import "server-only";
import { productWorkspaceProfile, type ProductWorkspaceEnv } from "@codefox/shared/contracts/workspace-profile.ts";
import { defaultOrgId } from "./tenancy";

/**
 * What the company is called, as Codefox Admin holds it.
 *
 * With Admin connected (the feed pair `lib/admin-feed.ts` reads) the company's name is Admin's to set, on Company &
 * sign-in, and Arctic follows it: Settings shows it as "Set in Admin" with no field, and the rename route refuses.
 * Running alone, or until Admin has answered, the name is the one Arctic stored, as it always was. Nothing here
 * writes to `organizations`, so disconnecting Admin gives the workspace back exactly the name it had.
 *
 * Admin holds one company, and an Arctic server can hold several workspaces (a second mapped organization, a
 * personal workspace on the playground). So Admin names the install's home organization only (`defaultOrgId`, the
 * one `orgBrand` already treats as the install's); every other workspace keeps its own name and its own field.
 *
 * Never throws: the shared reader answers from memory and refreshes behind the caller, so Admin is on no request's
 * path. Only a process that knows nothing yet waits, once, for two seconds, and only in `companyNameNow`.
 */
const { workspaceAdminUrl, workspaceName, workspaceProfile } = productWorkspaceProfile(
  "recall",
  () => process.env as ProductWorkspaceEnv,
);

/** Admin's Company page when Admin names this organization; null when the organization keeps its own name. */
export function companyAdminUrl(orgId: string): string | null {
  return orgId === defaultOrgId() ? workspaceAdminUrl() : null;
}

/** The organization's name right now, without waiting: Admin's once it has answered, else the stored one. */
export function companyName(orgId: string, stored: string | undefined): string | undefined {
  return companyAdminUrl(orgId) ? workspaceName(stored ?? "") || undefined : stored;
}

/** The same for a settings page, which can wait the once a cold process has to. */
export async function companyNameNow(orgId: string, stored: string): Promise<string> {
  return companyAdminUrl(orgId) ? ((await workspaceProfile())?.name ?? stored) : stored;
}

/** The sentence the rename route says while Admin holds the name, or null when Arctic does. */
export function companyRenameRefusal(orgId: string): string | null {
  const url = companyAdminUrl(orgId);
  return url ? `The company's name is set in Codefox Admin, at ${url}. Change it there.` : null;
}
