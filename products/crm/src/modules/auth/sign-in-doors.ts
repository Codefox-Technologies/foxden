import { signInMethods, type SignInMethods } from "@codefox/shared/auth/sign-in-methods.ts";
import { allowedEmailDomains, entraConfig, env, features } from "@/config/env";

/**
 * With Codefox Admin configured the direct Google and Microsoft doors go dark, because Admin checks the
 * grant; the password stays as the break-glass door. The start routes and callbacks must refuse from this
 * too, so a hidden button never leaves a live route behind it. Google's callback refuses only its sign-in
 * leg: connecting a mailbox is not a door.
 */
export function signInDoors(): SignInMethods {
  return signInMethods({
    codefox: features.codefoxSso(),
    google: features.googleSso(),
    entra: features.entraSso(),
    // The playground signs in with Cloud's issuer alone.
    password: env().PLAYGROUND_MODE !== "on",
  });
}

/**
 * The door the sign-in copy names, so it never sends a person to a button that is not drawn. `both` is a
 * standalone instance with Google and Microsoft; `none` draws no button at all.
 */
export type SignInDoor = "codefox" | "google" | "entra" | "both" | "none";

export function signInDoor(doors: SignInMethods): SignInDoor {
  if (doors.codefox) return "codefox";
  if (doors.google) return doors.entra ? "both" : "google";
  return doors.entra ? "entra" : "none";
}

/**
 * Who becomes a member by where their account lives: a verified account on an `ALLOWED_EMAIL_DOMAINS`
 * domain, or a Microsoft account in a directory on `ENTRA_ALLOWED_TENANTS`. Null under Codefox Admin
 * (Admin admits on its own grant) or with neither provider.
 */
interface WorkplaceJoin {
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
