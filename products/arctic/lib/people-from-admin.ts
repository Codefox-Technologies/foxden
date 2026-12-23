import { originFor } from "@codefox/shared/apps/registry.ts";
import { peopleChangeRefusal, peopleFromAdminIssues } from "@codefox/shared/access";
import { admissionMode } from "./deployment";
import { MEMBERSHIP_ADMIN_URL_KEY } from "./directory";

/**
 * With `admin`, Codefox Admin decides roles and who is in, and Arctic's own People pages refuse. It is
 * refused, and the box behaves as `arctic`, when Admin is not connected, when the issuer is Foxden Cloud's or
 * admission is invite-only (Cloud only confirms who somebody is, so its assertion must not decide who
 * administers a workspace), or when `MEMBERSHIP_ADMIN_URL` names another directory. Not cached.
 */

export const PEOPLE_MANAGED_BY_KEY = "PEOPLE_MANAGED_BY";

export type PeopleManagedBy = "admin" | "arctic";

type Env = Record<string, string | undefined>;

/** `<cloud origin>/sso/<installationId>`; Admin's issuer is a bare origin. */
export function isCloudIssuer(issuer: string | undefined): boolean {
  const raw = issuer?.trim();
  if (!raw) return false;
  try {
    const url = new URL(raw);
    return /^\/sso\//.test(url.pathname);
  } catch {
    return false;
  }
}

/** Null when it can. */
export function peopleFromAdminIssue(env: Env = process.env): string | null {
  const raw = env[PEOPLE_MANAGED_BY_KEY]?.trim() ?? "";
  if (raw === "" || raw === "arctic") return null;
  if (raw !== "admin") {
    return `is \`${env[PEOPLE_MANAGED_BY_KEY]}\`, which is neither \`admin\` nor \`arctic\`; Arctic manages its own people.`;
  }
  const notConnected = peopleFromAdminIssues({
    PEOPLE_MANAGED_BY: "admin",
    CODEFOX_AUTH_ISSUER: env.CODEFOX_AUTH_ISSUER?.trim() || undefined,
    CODEFOX_AUTH_ORIGIN: env.CODEFOX_AUTH_ORIGIN?.trim() || undefined,
    CODEFOX_AUTH_FEED_SECRET: env.CODEFOX_AUTH_FEED_SECRET?.trim() || undefined,
    ACCESS_ENFORCEMENT: env.ACCESS_ENFORCEMENT,
  });
  if (notConnected) return `refused: ${notConnected}. Arctic manages its own people until then.`;
  if (isCloudIssuer(env.CODEFOX_AUTH_ISSUER)) {
    return "is `admin` but CODEFOX_AUTH_ISSUER is Foxden Cloud's, which holds no grants; refused, and Arctic manages its own people. Only Codefox Admin's issuer can be the master.";
  }
  if (admissionMode(env) === "members") {
    return "is `admin` but ARCTIC_ADMISSION is `members` (invite only, as on Foxden Cloud), where this workspace's own invitations decide who is in; refused, and Arctic manages its own people.";
  }
  if (env[MEMBERSHIP_ADMIN_URL_KEY]?.trim()) {
    return "is `admin` but MEMBERSHIP_ADMIN_URL already names the directory that manages people here; refused, and that directory stays in charge.";
  }
  return null;
}

/** `admin` only when nothing refuses it. */
export function peopleManagedBy(env: Env = process.env): PeopleManagedBy {
  return env[PEOPLE_MANAGED_BY_KEY]?.trim() === "admin" && !peopleFromAdminIssue(env) ? "admin" : "arctic";
}

/** Null when nothing names Admin's origin. */
export function adminPeopleUrl(env: Env = process.env): string | null {
  const origin = originFor("management", env);
  return origin ? `${origin}/people` : null;
}

/** Null while Arctic manages people. */
export function peopleFromAdminRefusal(env: Env = process.env): string | null {
  if (peopleManagedBy(env) !== "admin") return null;
  // The issue check already required CODEFOX_AUTH_ORIGIN.
  return peopleChangeRefusal(adminPeopleUrl(env) ?? env.CODEFOX_AUTH_ORIGIN!.trim());
}
