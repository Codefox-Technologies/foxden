import { WORKSPACE_NAME_MAX } from "@codefox/shared/contracts/workspace-profile.ts";
import type { Db } from "@/db/client";
import { setIdentityName } from "@/modules/identities/service";
import { OrgRefused, updateOrg } from "./service";

/** Writes the name alone: the domain and who may join are changed on Sign-in. */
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
