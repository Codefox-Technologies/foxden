/**
 * Pure: no database, clock or env reads, so every product decides identically. Not the only enforcement: assertion
 * issuance is the fail-closed floor, so `off` means "not yet enforcing", never "no access control".
 */

// In `tenancy/store.ts` to keep `/tenancy` dependency-free.
import { type AppId } from "../contracts/events.ts";
import type { AppGrant } from "../tenancy/store.ts";

/**
 * `off` does not evaluate (`wouldDeny: false` is not approval); `shadow` evaluates and always allows; only
 * `enforce` can deny.
 */
export type EnforcementMode = "off" | "shadow" | "enforce";

/** Closed set: these land in audit lines and dashboards. */
export const ACCESS_DENY_CODES = [
  "no_grant",
  "grant_revoked",
  "grant_expired",
  "grant_not_yet_active",
  "grant_app_mismatch",
  /**
   * No feed facts at all yet. `enforce` reports it but never acts on it: denying would let an unreachable console
   * lock everyone out.
   */
  "no_fact_yet",
] as const;

export type AccessDenyCode = (typeof ACCESS_DENY_CODES)[number];

export interface AccessDecision {
  allow: boolean;
  /** What `enforce` would decide; always `false` under `off`. */
  wouldDeny: boolean;
  reason: AccessDenyCode | null;
}

export interface EvaluateAccessInput {
  grant: AppGrant | null;
  mode: EnforcementMode;
  now: Date;
  /**
   * The app being entered, so a grant for another app is refused. `null` says on purpose that the grant was already
   * looked up for this app.
   */
  app: AppId | null;
  /** Defaults to `true`; only the feed runtime passes `false`, until its first successful fold. */
  haveFacts?: boolean;
}

export function evaluateAccess(input: EvaluateAccessInput): AccessDecision {
  if (input.mode === "off") return { allow: true, wouldDeny: false, reason: null };

  // Reported, never obeyed: console availability must not decide whether a product's sessions work.
  if (input.haveFacts === false) {
    return { allow: true, wouldDeny: true, reason: "no_fact_yet" };
  }

  const reason = denyReason(input.grant, input.now, input.app);
  const wouldDeny = reason !== null;
  return { allow: input.mode === "enforce" ? !wouldDeny : true, wouldDeny, reason };
}

/** Absent dates mean "not set": no `revokedAt` is live, no `expiresAt` is perpetual. */
function denyReason(grant: AppGrant | null, now: Date, app: AppId | null): AccessDenyCode | null {
  if (!grant) return "no_grant";
  if (app !== null && grant.app !== app) return "grant_app_mismatch";

  const at = now.getTime();
  // Negated comparisons so a malformed (NaN) date denies instead of silently allowing.
  if (!(at >= Date.parse(grant.grantedAt))) return "grant_not_yet_active";
  if (grant.revokedAt !== null && !(at < Date.parse(grant.revokedAt))) return "grant_revoked";
  if (grant.expiresAt != null && !(at < Date.parse(grant.expiresAt))) return "grant_expired";
  return null;
}

export type OrgKind = "home" | "client";

/**
 * Whether a client organisation may be granted each app. An app with no tenancy scoping lets any session see every
 * client's records, so it stays home-only until it gains real tenancy. Must be enforced at grant creation,
 * assertion issuance and the importer, never in the UI alone.
 */
export const CLIENT_GRANTABLE: Readonly<Record<AppId, boolean>> = {
  recall: true,
  fennec: false,
  pulse: true,
  management: false,
  corsac: false,
  pampas: false,
  communications: true,
  cape: false,
  library: true,
  // No tenancy columns (one organisation per install), so home-only, as Pampas.
  growth: false,
  // One workspace per installation. Client portal access has its own identity boundary.
  sechura: false,
};

export function isGrantable(app: AppId, orgKind: OrgKind): boolean {
  return orgKind === "home" || CLIENT_GRANTABLE[app] === true;
}

/** Roles each app accepts, verbatim. Never mapped between apps: the same word names different permissions. */
export const APP_ROLE_VOCABULARY: Record<AppId, readonly string[]> = {
  recall: ["admin", "member"],
  // `manager` is a Fennec member who sees the whole team's records (stored as `member` plus `seesTeam`), so it is
  // not one of the shared `ROLES`. Least powerful last: the console's grant form defaults to the last word.
  fennec: ["admin", "manager", "member"],
  // Admin's own words; its code reads `role === "owner"`. Do not "fix" to match the products.
  management: ["owner", "member"],
  // Admission only: the product's own membership role decides what a person can do there.
  pulse: ["admin", "member"],
  // Role enforcement stays local to each product; the feed only decides whether you are in.
  corsac: ["admin", "member"],
  pampas: ["admin", "member"],
  // Admission only: Culpeo's own `users.role` decides what an operator can do.
  communications: ["admin", "member"],
  // Admission only: Cape's own roles decide. `lead` is Cape's team lead (stored as `member` plus `team_lead`), so it
  // is not one of the shared `ROLES`; Cape applies it only while Admin manages its people. Least powerful last.
  cape: ["admin", "lead", "member"],
  // Admission only. Space rights are per space and never a grant word. Not home-only: every row carries
  // `organisation_id` and Admin's assertion names the organisation.
  library: ["admin", "member"],
  // Growth: the suite's two roles, admission only, as Pampas and Library.
  growth: ["admin", "member"],
  sechura: ["admin", "member", "guest"],
};

/** Case-sensitive: roles are stored and compared verbatim. */
export function isRoleValid(app: AppId, role: string): boolean {
  return APP_ROLE_VOCABULARY[app].includes(role);
}

/**
 * Logs an access decision and says whether the caller must send the user away. `shadow` logs `wouldDeny` without
 * obeying it, so an operator can confirm zero false positives before enforcing. Logs the user id, never the
 * address.
 */
export function logAccessDecision(
  userId: string,
  decision: AccessDecision,
  logger: { warn: (message: string) => void } = console,
): boolean {
  if (!decision.allow) {
    logger.warn(`[access] denying ${userId}: ${decision.reason}`);
    return false;
  }
  if (decision.wouldDeny) {
    logger.warn(`[access] would deny ${userId}: ${decision.reason}`);
  }
  return true;
}
