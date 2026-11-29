import { signInMethods, type SignInMethods } from "@codefox/shared/auth/sign-in-methods.ts";
import { allowedEmailDomains, entraConfig, env, features } from "@/config/env";

/**
 * Which sign-in doors this instance draws AND serves — the suite rule
 * (`@codefox/shared/auth/sign-in-methods`): with Codefox Admin configured, the
 * direct Google and Microsoft doors go dark, because Admin offers both and
 * checks the grant; the password stays as the break-glass door. The login page
 * draws from this, and the Google/Entra start routes and both callbacks refuse
 * from it, so a hidden button never leaves a live route behind it. (Google's
 * callback refuses only its sign-in leg: connecting a mailbox is not a door.)
 */
export function signInDoors(): SignInMethods {
  return signInMethods({
    codefox: features.codefoxSso(),
    google: features.googleSso(),
    entra: features.entraSso(),
    // The playground signs in with Cloud's issuer alone (config/playground.ts).
    password: env().PLAYGROUND_MODE !== "on",
  });
}

/**
 * The door the sign-in copy names — the login subtitle, its no-password hint
 * and Settings' password row — so none of them sends a person to a button
 * that is not drawn. Same precedence as the login caption; `both` is a
 * standalone instance with Google and Microsoft, where naming one would point
 * the other's people at the wrong button. `none` draws no button at all.
 */
export type SignInDoor = "codefox" | "google" | "entra" | "both" | "none";

export function signInDoor(doors: SignInMethods): SignInDoor {
  if (doors.codefox) return "codefox";
  if (doors.google) return doors.entra ? "both" : "google";
  return doors.entra ? "entra" : "none";
}

/**
 * Who becomes a member by where their account lives, on the doors this instance
 * serves itself: a verified Google or Microsoft account on an `ALLOWED_EMAIL_DOMAINS`
 * domain, and a Microsoft account in a directory on `ENTRA_ALLOWED_TENANTS`. Null
 * under Codefox Admin (Admin admits on its own grant) or with neither provider. The
 * login caption, Settings, People and Settings, Organization read it, so none of
 * them names only Google's rule while Microsoft admits too.
 */
export interface WorkplaceJoin {
  door: "google" | "entra" | "both";
  domains: string[];
  tenants: string[];
}

export function workplaceJoin(doors: SignInMethods = signInDoors()): WorkplaceJoin | null {
  const door = signInDoor(doors);
  if (door !== "google" && door !== "entra" && door !== "both") return null;
  return {
    door,
    domains: allowedEmailDomains(),
    tenants: doors.entra ? [...(entraConfig()?.allowedTenants ?? [])] : [],
  };
}
