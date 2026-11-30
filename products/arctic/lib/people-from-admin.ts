import { originFor } from "@codefox/shared/apps/registry.ts";
import { peopleChangeRefusal, peopleFromAdminIssues } from "@codefox/shared/access";
import { admissionMode } from "./deployment";
import { MEMBERSHIP_ADMIN_URL_KEY } from "./directory";

/**
 * Who manages Arctic's people: `PEOPLE_MANAGED_BY` (`admin` | `arctic`, blank
 * is `arctic`). Fennec's switch (FNC-497), read here from `process.env`
 * because Arctic has no env schema; the rules are the shared kit's
 * (`@codefox/shared/access`, `people-master.ts`).
 *
 * With `admin`, Codefox Admin is the master: the role it grants becomes
 * `users.role` at each Codefox sign-in and on a periodic fold of the feed's
 * live grants (`lib/people-fold.ts`), a person Arctic deactivated is switched
 * back on by a grant given since, and the People page, its routes and the
 * member MCP tools refuse with `peopleChangeRefusal`. Blank or `arctic`,
 * nothing here says anything and Arctic is exactly what it was.
 *
 * `admin` is refused, and the box behaves as `arctic`, when it cannot mean
 * what it says (`peopleFromAdminIssue`, named at boot by `collectConfigIssues`):
 *
 *  - Admin is not connected (the shared `peopleFromAdminIssues`);
 *  - the issuer is Foxden Cloud's (`<cloud origin>/sso/<id>`), or
 *    admission is invite only (`ARCTIC_ADMISSION=members`, which Cloud sets on
 *    every instance). Cloud holds no grants and confirms only who somebody is;
 *    reading a role off its assertion would let the issuer, not the
 *    workspace, decide who administers it. Arctic ignores its `app_role`;
 *  - `MEMBERSHIP_ADMIN_URL` already names another directory (`lib/directory.ts`).
 *    Two masters disagree; the one already set wins.
 *
 * Read on every call, not cached, like `lib/admin-feed.ts`. Pure and not
 * `server-only`, so its tests need no mocks.
 */

export const PEOPLE_MANAGED_BY_KEY = "PEOPLE_MANAGED_BY";

export type PeopleManagedBy = "admin" | "arctic";

type Env = Record<string, string | undefined>;

/**
 * Is this issuer Foxden Cloud's per-instance one (`<cloud origin>/sso/<installationId>`)? Read from the path, the
 * one shape Cloud hands every instance, so no Cloud address is written here. Admin's issuer is a bare origin.
 */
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

/** Why `PEOPLE_MANAGED_BY` cannot do what it says on this box, or null. Arctic then manages its own people. */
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

/** `admin` only when it was asked for and nothing refuses it. */
export function peopleManagedBy(env: Env = process.env): PeopleManagedBy {
  return env[PEOPLE_MANAGED_BY_KEY]?.trim() === "admin" && !peopleFromAdminIssue(env) ? "admin" : "arctic";
}

/** Codefox Admin's People page, from the suite's origin for Admin, or null when nothing names one. */
export function adminPeopleUrl(env: Env = process.env): string | null {
  const origin = originFor("management", env);
  return origin ? `${origin}/people` : null;
}

/** The sentence every refused People door says while Admin manages people, or null when Arctic does. */
export function peopleFromAdminRefusal(env: Env = process.env): string | null {
  if (peopleManagedBy(env) !== "admin") return null;
  // The issue check already demanded CODEFOX_AUTH_ORIGIN, so the URL is there; the fallback keeps the type honest.
  return peopleChangeRefusal(adminPeopleUrl(env) ?? env.CODEFOX_AUTH_ORIGIN!.trim());
}
