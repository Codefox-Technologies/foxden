/**
 * Null unless BOTH `CODEFOX_AUTH_ISSUER` is set and Admin's origin resolves. The apex may supply the link, never
 * the decision: an apex must not silently enable a feature.
 */

import { originFor } from "../apps/registry.ts";

export interface CentralDirectory {
  /** Admin's People page. */
  adminUrl: string;
}

export function centralDirectory(env: Record<string, string | undefined>): CentralDirectory | null {
  if (!env.CODEFOX_AUTH_ISSUER?.trim()) return null;
  const origin = originFor("management", env);
  return origin ? { adminUrl: `${origin}/people` } : null;
}

/** Admin's home while the product is connected, else null. Falls back to the issuer, which is Admin's own address. */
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
