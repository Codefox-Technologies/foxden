import { allowedEmailDomains } from "@codefox/shared/env";

/**
 * SCIM is for standalone installs only: under Codefox Admin, its directory is the master. Then every
 * /scim/v2 endpoint answers 404 before it reads a token, and no token is minted. Read live from the
 * environment, by the shared `ssoEnabled` rule.
 */
export function scimDark(raw: Record<string, string | undefined> = process.env): boolean {
  if (raw.CODEFOX_AUTH_ISSUER?.trim()) return true;
  return (raw.CODEFOX_SSO ?? "").split(",").map((s) => s.trim()).includes("sechura");
}

export const SCIM_DARK_DETAIL =
  "SCIM is off: this workspace signs people in through Foxden Admin, so Admin's directory adds and removes them.";

/**
 * While set, SCIM creates and changes only people on one of those domains (exact match), so a leaked token
 * can't plant an account the sign-in rules would refuse. Null when unset: SCIM then creates nobody and
 * moves no address, but still manages the members who exist. Read raw, because the parsed env fills a
 * default.
 */
export function scimAllowedDomains(raw: Record<string, string | undefined> = process.env): string[] | null {
  const value = raw.ALLOWED_EMAIL_DOMAINS?.trim();
  return value ? allowedEmailDomains(value) : null;
}
