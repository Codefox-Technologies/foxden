import { productPeopleProfiles } from "@codefox/shared/contracts/people-profile.ts";
import { productWorkspaceProfile } from "@codefox/shared/contracts/workspace-profile.ts";
import { config } from "@/lib/config";

/**
 * How often Culpeo asks Admin again. The reader answers from memory and refreshes behind the caller, so the load that
 * finds the interval over still shows the old brand and the next one shows the new: a change lands in the interval
 * plus one load. At the shared 60 s that was 63 to 66 s for the widget (soft-launch test); 30 s keeps it inside
 * a minute at two signed reads a minute per process, and only while Culpeo has traffic.
 */
export const WORKSPACE_REFRESH_MS = 30_000;

const profile = productWorkspaceProfile("communications", config, { refreshIntervalMs: WORKSPACE_REFRESH_MS });
export const { serverSetupUrl, workspaceAdminUrl, workspaceBrand } = profile;
const { workspaceName } = profile;

/**
 * Each person's name and photo as Codefox Admin holds them: `accountFace` is the rail's account block, and
 * `profileUrl` is Admin's profile page. Alone, Culpeo's own name, no photo and no link.
 */
export const { accountFace } = productPeopleProfiles("communications", config);

/**
 * What the organisation is called.
 *
 * Culpeo's name is `ORG_NAME`, written at install. With Codefox Admin connected the company's name is Admin's to
 * set (Company & sign-in), and Culpeo follows it: a rename there reaches the sign-in page, the widget's default
 * title, staff and reply emails and exports within about a minute, with no restart. Running alone, or until Admin
 * has answered, the name is `ORG_NAME` as it always was.
 *
 * Never waits and never throws: the shared reader answers from memory and refreshes behind the caller, so Admin is
 * not on any request's path.
 *
 * One reader is left on `ORG_NAME`: the name a conversational reply introduces itself with (`lib/ai/config.ts`),
 * which is read from the raw environment so a prompt never needs the whole app's configuration.
 */
export function organisationName(): string {
  return workspaceName(config().ORG_NAME);
}
