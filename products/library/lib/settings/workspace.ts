import { productPeopleProfiles } from "@codefox/shared/contracts/people-profile.ts";
import { productWorkspaceProfile } from "@codefox/shared/contracts/workspace-profile.ts";
import { env } from "@/lib/config/env";

/**
 * What Foxden Admin holds for the company, as Library reads it:
 * the company's brand, and the addresses of Admin's own pages. Read with the feed pair Library already
 * holds and kept in memory, so Admin is on no request's path. Every answer is null whenever Admin is not connected,
 * and a Library running alone keeps each of its own pages and fields.
 *
 * - `serverSetupUrl`: Admin's page for the whole server, where a connected Library's Server part leads.
 * - `workspaceAdminUrl`: Admin's Company page, where "Set in Foxden Admin" links to.
 * - `workspaceProfile`: the company's profile, its brand included (`lib/render/company-brand.ts` layers it).
 * - `workspaceName`: the company's name without waiting, Admin's once it has answered, else the caller's own (the
 *   brain tells a model who "we" are with it, lib/brain/page/keep.ts).
 */
export const { serverSetupUrl, workspaceAdminUrl, workspaceProfile, workspaceName } = productWorkspaceProfile("library", env);

/**
 * Each person's name and photo as Foxden Admin holds them: `accountFace` is the rail's account block, `personProfile`
 * anyone's (Show authors' faces), and `profileUrl` is Admin's profile page. Alone, Library's own name, no photo and no link.
 */
export const { accountFace, personProfile, profileUrl } = productPeopleProfiles("library", env);

/**
 * Whether this person can open Foxden Admin's console, so a link into it goes somewhere: the suite's Owner. Anyone else
 * who manages Library would land on Admin's sign-in, so Settings does not offer them the way there. Alone, false (and
 * nothing leads to Admin then).
 */
export async function opensAdmin(user: { email: string; name?: string | null }): Promise<boolean> {
  return (await accountFace(user)).owner === true;
}
