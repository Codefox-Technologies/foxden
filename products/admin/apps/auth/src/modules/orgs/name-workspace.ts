import { WORKSPACE_NAME_MAX } from "@codefox/shared/contracts/workspace-profile.ts";
import type { Db } from "@/db/client";
import { setIdentityName } from "@/modules/identities/service";
import { OrgRefused, updateOrg } from "./service";

/**
 * What the company is called, and (for an Owner who came in by an emailed link, so no provider named them) who they
 * are: Home's first question and Company's name field, and Admin's MCP tool. Only the name is written: the domain and
 * who may join stay as they are, changed on Sign-in.
 */
export async function nameWorkspace(
  db: Db,
  input: { orgId: string; company: string; ownName?: string | null; actorIdentityId: string },
): Promise<void> {
  if (input.company.length > WORKSPACE_NAME_MAX) {
    throw new OrgRefused("name_too_long", `A company name is at most ${WORKSPACE_NAME_MAX} characters.`);
  }
  await updateOrg(db, input.orgId, { name: input.company, actorIdentityId: input.actorIdentityId });
  if (input.ownName) await setIdentityName(db, input.actorIdentityId, input.ownName, input.actorIdentityId);
}
