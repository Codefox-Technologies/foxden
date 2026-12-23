import { productWorkspaceProfile } from "@codefox/shared/contracts/workspace-profile.ts";
import { productPeopleProfiles } from "@codefox/shared/contracts/people-profile.ts";
import { env } from "@/config/env";

/**
 * Kept in memory, so Admin is never on a request path. Null when Admin is not connected, has not answered
 * yet, or refused. Fennec's `brands` (sending identities, the portal's name) are a different thing and
 * stay Fennec's.
 */
export const { workspaceAdminUrl, serverSetupUrl, workspaceProfile } = productWorkspaceProfile("fennec", env);

/** Alone, Fennec's own name and no photo. */
export const { accountFace } = productPeopleProfiles("fennec", env);
