import { cache } from "react";
import type { SettingsInAdmin } from "@codefox/shared/access/ia.ts";
import { productPeopleProfiles } from "@codefox/shared/contracts/people-profile.ts";
import { productWorkspaceProfile } from "@codefox/shared/contracts/workspace-profile.ts";
import { codefoxAuthConfig, env, peopleAdminUrl } from "@/lib/config/env";

const people = productPeopleProfiles("sechura", env);
export const accountFace = cache((email: string, name: string) => people.accountFace({ email, name }));
export const { workspaceProfile, workspaceProfileNow, workspaceName, workspaceBrand, workspaceAdminUrl, serverSetupUrl } =
  productWorkspaceProfile("sechura", env);

export function settingsInAdmin(): SettingsInAdmin {
  return { people: peopleAdminUrl(), company: workspaceAdminUrl() };
}

export async function settingsAccess(person: { email?: string | null; name: string; role?: string | null; kind: string }) {
  const face = await accountFace(person.email ?? "", person.name);
  return {
    manage: person.kind === "member" && person.role === "admin",
    inAdmin: settingsInAdmin(), opensAdmin: face.owner === true, profileUrl: face.profileHref, serverUrl: serverSetupUrl(),
    signInInAdmin: codefoxAuthConfig() !== null,
  };
}
