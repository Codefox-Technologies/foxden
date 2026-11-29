/**
 * Central-directory mode for Fennec and Corsac: when a deployment signs people
 * in through Codefox Admin, Admin's People page is where somebody is invited,
 * so the product's own People page points there instead of offering a second
 * invite form.
 *
 * On only when BOTH are true:
 *
 *  - `CODEFOX_AUTH_ISSUER` is set — the product's own switch to central
 *    sign-in (its `codefoxAuthConfig`). Never inferred from an apex: an apex
 *    must not silently enable a feature (AGENTS.md).
 *  - Admin's origin resolves through `originFor` (its `CODEFOX_AUTH_ORIGIN`,
 *    else `CODEFOX_APEX`). The apex may supply the link, never the decision.
 *
 * Unset, null, and the page is exactly what it was. Arctic has the older,
 * stricter version of this keyed on its own `MEMBERSHIP_ADMIN_URL`
 * (`products/arctic/lib/directory.ts`), because its directory can be one that
 * is not Codefox Admin at all (Acme Auth).
 *
 * Dependency-free, like the rest of this module.
 */

import { originFor } from "../apps/registry.ts";

export interface CentralDirectory {
  /** Admin's People page — the one place to invite somebody. */
  adminUrl: string;
}

export function centralDirectory(env: Record<string, string | undefined>): CentralDirectory | null {
  if (!env.CODEFOX_AUTH_ISSUER?.trim()) return null;
  const origin = originFor("management", env);
  return origin ? { adminUrl: `${origin}/people` } : null;
}

/**
 * Admin's home (where a person's products are) while the product is connected to Admin, else null: Admin's origin
 * when the product knows it, else the issuer it signs in through, which is Admin's own address.
 */
export function adminHome(env: Record<string, string | undefined>): string | null {
  const issuer = env.CODEFOX_AUTH_ISSUER?.trim();
  if (!issuer) return null;
  const origin = originFor("management", env) ?? issuer.replace(/\/+$/, "");
  return /^https?:\/\//i.test(origin) ? `${origin}/` : null;
}

export const DIRECTORY_COPY = {
  blurb:
    "Who can sign in is managed in the organization's directory, not here. Invite people there; their role in this product is still set here.",
  open: "Open the directory",
  refusal: (dir: CentralDirectory) =>
    `Who can sign in is managed in the organization's directory, at ${dir.adminUrl}. Invite people there.`,
} as const;
