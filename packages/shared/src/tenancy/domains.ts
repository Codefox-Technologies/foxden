/**
 * Pure tenancy primitives: one org per verified email domain, its id derived from the domain.
 * Configuration arrives as an argument, so these run in Edge, Node and tests alike.
 */

/** A tenant. `id` is derived from `domain` via {@link orgIdForDomain}. */
export interface Org {
  id: string;
  domain: string;
  name: string;
}

export interface OrgUser {
  id: string;
  email: string;
  name?: string | null;
  image?: string | null;
  orgId: string;
  role: OrgRole;
}

export type OrgRole = "admin" | "member";

/** Never auto-provision these, even when allowlisted: a freemail domain would put strangers in one shared tenant. */
export const NON_PROVISIONABLE_DOMAINS: readonly string[] = [
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "yahoo.com",
  "ymail.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "pm.me",
  "gmx.com",
  "gmx.net",
  "mail.com",
  "zoho.com",
  "yandex.com",
  "yandex.ru",
  "qq.com",
  "163.com",
  "126.com",
  "naver.com",
  "hey.com",
  "fastmail.com",
  "tutanota.com",
  "tuta.io",
  "hushmail.com",
  "duck.com",
  // Disposable / throwaway providers.
  "mailinator.com",
  "guerrillamail.com",
  "10minutemail.com",
  "yopmail.com",
  "sharklasers.com",
  "temp-mail.org",
  "trashmail.com",
];

const NON_PROVISIONABLE = new Set(NON_PROVISIONABLE_DOMAINS);

/** Is this a free-mail or disposable domain (the one list above)? `@gmail.com` and `gmail.com` are the same. */
export function isFreeMailDomain(domain: string): boolean {
  return NON_PROVISIONABLE.has(domain.trim().toLowerCase().replace(/^@/, ""));
}

/** The free-mail domains in a comma-separated list, lowercased and in the order written. */
export function freeMailDomainsIn(value: string | undefined | null): string[] {
  return parseList(value)
    .map((d) => d.replace(/^@/, ""))
    .filter(isFreeMailDomain);
}

/**
 * What a sign-in domain setting says when it lists a free-mail domain. A domain here means "everyone at it is one of
 * us", which is true of acme.com and false of gmail.com: listing it would admit every account at the provider. One
 * sentence for every product, `key` being the variable the operator has to fix.
 */
export function freeMailDomainIssue(key: string, value: string | undefined | null): string | null {
  const found = freeMailDomainsIn(value);
  if (found.length === 0) return null;
  return (
    `${key} lists ${found.join(", ")}, a free-mail domain: every account there would be let in. ` +
    `Use your organisation's own domain (for example acme.com) and invite anyone who has only a personal address`
  );
}

/** Parse a comma-separated env value into a lowercased, de-blanked list. */
export function parseList(value: string | undefined | null): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

/** The domain part of an email, lowercased. `""` when the input isn't an address. */
export function domainOf(email: string): string {
  const at = email.lastIndexOf("@");
  if (at === -1) return "";
  return email.slice(at + 1).trim().toLowerCase();
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Stable org id from a domain (`codefox.ai` → `org_codefox_ai`), so products agree on a tenant without sharing a table. */
export function orgIdForDomain(domain: string): string {
  return (
    "org_" +
    domain
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
  );
}

/** Human-ish org name from a domain: `codefox.ai` → `Codefox`. */
export function orgNameForDomain(domain: string): string {
  const base = domain.split(".")[0] || domain;
  return base.charAt(0).toUpperCase() + base.slice(1);
}

export interface TenancyPolicy {
  /** Domains permitted to sign in. Empty = single-tenant fallback, allow all. */
  allowedDomains: string[];
  adminEmails: string[];
  /** Domain → explicit org id, overriding the derived one (external tenants). */
  explicitOrgs?: Record<string, string>;
}

/** Build a policy from the standard Codefox env var names. */
export function policyFromEnv(env: NodeJS.ProcessEnv = process.env): TenancyPolicy {
  return {
    allowedDomains: parseList(env.ALLOWED_EMAIL_DOMAINS),
    adminEmails: parseList(env.ADMIN_EMAILS),
    explicitOrgs: parseExplicitOrgs(env.EXPLICIT_ORG_DOMAINS),
  };
}

/** `acme.com=org_acme,beta.io=org_beta` → `{ "acme.com": "org_acme", ... }`. */
export function parseExplicitOrgs(value: string | undefined | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of parseList(value)) {
    const eq = entry.indexOf("=");
    if (eq <= 0) continue;
    const domain = entry.slice(0, eq).trim();
    const orgId = entry.slice(eq + 1).trim();
    if (domain && orgId) out[domain] = orgId;
  }
  return out;
}

export function isDomainAllowed(email: string, policy: TenancyPolicy): boolean {
  const domain = domainOf(email);
  if (!domain) return false;
  // No allowlist = single-tenant fallback; NOT a licence to auto-provision (see isAutoProvisionable).
  if (policy.allowedDomains.length === 0) return true;
  return policy.allowedDomains.includes(domain);
}

/** May a first sign-in from this domain create an org? Stricter than isDomainAllowed: freemail never derives one. */
export function isAutoProvisionable(email: string, policy: TenancyPolicy): boolean {
  const domain = domainOf(email);
  if (!domain) return false;
  if (NON_PROVISIONABLE.has(domain)) return false;
  if (policy.explicitOrgs?.[domain]) return false;
  return isDomainAllowed(email, policy);
}

/** Explicit mapping, else the derived id when auto-provisionable; null means "needs an explicit invite", not an error. */
export function resolveOrgId(email: string, policy: TenancyPolicy): string | null {
  const domain = domainOf(email);
  if (!domain) return null;
  const explicit = policy.explicitOrgs?.[domain];
  if (explicit) return explicit;
  if (!isAutoProvisionable(email, policy)) return null;
  return orgIdForDomain(domain);
}

export function roleForEmail(email: string, policy: TenancyPolicy): OrgRole {
  return policy.adminEmails.includes(normalizeEmail(email)) ? "admin" : "member";
}

/** The org that pre-auth / legacy rows are backfilled to (first allowed domain). */
export function defaultOrgId(policy: TenancyPolicy, fallbackDomain = "codefox.ai"): string {
  return orgIdForDomain(policy.allowedDomains[0] ?? fallbackDomain);
}
