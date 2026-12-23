import "server-only";
import {
  productWorkspaceProfile,
  type ProductWorkspaceEnv,
  type WorkspaceBrand,
} from "@codefox/shared/contracts/workspace-profile.ts";
import { defaultOrgId } from "./tenancy";

/**
 * With Admin connected the company's name is Admin's to set. Nothing here writes to `organizations`, so
 * disconnecting gives the old name back. Admin names only the install's home organization (`defaultOrgId`);
 * other workspaces keep their own. Never throws. Answers come from memory; only a cold process waits, once, in
 * `companyNameNow`.
 */
const { workspaceAdminUrl, workspaceBrand, workspaceName, workspaceProfile } = productWorkspaceProfile(
  "recall",
  () => process.env as ProductWorkspaceEnv,
);

/** Null when the organization keeps its own name. */
export function companyAdminUrl(orgId: string): string | null {
  return orgId === defaultOrgId() ? workspaceAdminUrl() : null;
}

/**
 * The app takes only its logo, because Arctic's accent is measured for contrast against its own surfaces; a
 * mail takes the colour too. Null when the organization keeps its own, or Admin has none or has not answered.
 * An organization's own logo still wins (`overCompanyBrand`).
 */
export function companyBrand(orgId: string): WorkspaceBrand | null {
  return companyAdminUrl(orgId) ? workspaceBrand() : null;
}

/** Without waiting: Admin's once it has answered, else the stored one. */
export function companyName(orgId: string, stored: string | undefined): string | undefined {
  return companyAdminUrl(orgId) ? workspaceName(stored ?? "") || undefined : stored;
}

/** May wait, once, in a cold process. */
export async function companyNameNow(orgId: string, stored: string): Promise<string> {
  return companyAdminUrl(orgId) ? ((await workspaceProfile())?.name ?? stored) : stored;
}

/** Null when Arctic holds the name. */
export function companyRenameRefusal(orgId: string): string | null {
  const url = companyAdminUrl(orgId);
  return url ? `The company's name is set in Codefox Admin, at ${url}. Change it there.` : null;
}
