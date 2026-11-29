/**
 * Per-app access as pure decisions: `isGrantable`, `isRoleValid`, `evaluateAccess`.
 * No database, clock or env reads, so every product decides identically.
 * Not the only enforcement: assertion issuance is the fail-closed floor, so `off` here
 * means "the app is not yet enforcing", never "no access control".
 */

// `AppGrant` lives in `tenancy/store.ts` to keep `/tenancy` dependency-free; `auth/index.ts` re-exports it.
import { APP_IDS, type AppId } from "../contracts/events.ts";
import type { AppGrant } from "../tenancy/store.ts";

/**
 * `off` does not evaluate (`wouldDeny: false` is not approval); `shadow` evaluates
 * and always allows; `enforce` is the only mode that can deny.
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
   * No feed facts at all yet. The one code `enforce` reports but never acts on:
   * denying would let an unreachable console lock everyone out of a product.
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
   * The app being entered, so a grant for another app is refused. Required: `null` says on purpose that the grant
   * was already looked up for this app, so a caller can no longer skip the check by leaving it out.
   */
  app: AppId | null;
  /** Defaults to `true`; only the feed runtime passes `false`, until its first successful fold. */
  haveFacts?: boolean;
}

/** Contract checked exhaustively over (mode × grant-shape) in `tests/grants.test.ts`. */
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
 * Data-exposure guard: whether a client organisation may be granted each app. An app with
 * no tenancy scoping lets any session see every client's records, so it is home-only, and
 * flips to `true` only when it gains real tenancy. Every app is named, so a new `APP_IDS`
 * entry does not compile until someone decides, instead of being grantable by default.
 * Must be enforced at grant creation, assertion issuance and the importer, never in the UI alone.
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
};

/** The apps a client organisation may never be granted (`CLIENT_GRANTABLE` false). */
export const HOME_ORG_ONLY_APPS: readonly AppId[] = APP_IDS.filter((app) => !CLIENT_GRANTABLE[app]);

export function isGrantable(app: AppId, orgKind: OrgKind): boolean {
  return orgKind === "home" || CLIENT_GRANTABLE[app] === true;
}

export function grantableApps(orgKind: OrgKind): readonly AppId[] {
  return APP_IDS.filter((app) => isGrantable(app, orgKind));
}

/**
 * Roles each app accepts, verbatim. Never mapped between apps: the same word names
 * different permissions.
 */
export const APP_ROLE_VOCABULARY: Record<AppId, readonly string[]> = {
  recall: ["admin", "member"],
  // `manager` is a Fennec member who sees the whole team's records and numbers
  // (Fennec stores it as `member` plus its own `seesTeam`, migration 0206), so
  // it is a word here and not one of the shared `ROLES`. Least powerful last:
  // the console's grant form defaults to the last word.
  fennec: ["admin", "manager", "member"],
  // Admin's own words; its code reads `role === "owner"`. Do not "fix" to match the products.
  management: ["owner", "member"],
  // Admission only: the product's own membership role (leadership, lead,
  // engineer…) decides what a person can do there; the grant's word is never read.
  pulse: ["admin", "member"],
  // Role enforcement stays local to each product; the feed only decides whether you are in.
  corsac: ["admin", "member"],
  pampas: ["admin", "member"],
  // Culpeo (the support agent) — same two-role vocabulary as every other
  // governed product, staged ahead of SSO the way Corsac's was (0009).
  // Both halves are wired now: central sign-in (#1425) and, as
  // the access feed, so a grant minted here reaches Culpeo and
  // a revocation ends the session and the personal read key it issued. As
  // everywhere else the word is admission only — Culpeo's own `users.role`
  // decides what an operator can do there, and the local password door stays
  // available for an install with no console.
  communications: ["admin", "member"],
  // Cape Calls — staged enum-first the way Corsac (0009) and Pampas (0015)
  // were, with an empty, fail-closed vocabulary until its sign-in through this
  // console and its access feed were wired. Admission only, as for
  // Corsac and Pampas: Cape's own roles (agent, team lead, admin —
  // `products/cape/lib/auth/roles.ts`) stay local, and Cape never reads the
  // grant's word.
  //
  // `lead` is Cape's team lead, given in Admin like Fennec's
  // `manager`: Cape stores it as `member` plus its own `team_lead`
  // (migration 0014), so it is a word here and not one of the shared `ROLES`.
  // Cape applies it only while Admin manages its people
  // (`products/cape/lib/admin/people-from-admin.ts`). Least powerful last.
  cape: ["admin", "lead", "member"],
  // Library: the suite's two roles, admission only like the rest. Its space rights (read, edit,
  // manage) are per space and never a grant word (`access/spaces.ts`). Not home-org-only: every row
  // carries `organisation_id` and Admin's assertion names the organisation, so a client org's people
  // land in a Library organisation of their own, as in Arctic.
  library: ["admin", "member"],
};

/** Case-sensitive: roles are stored and compared verbatim. */
export function isRoleValid(app: AppId, role: string): boolean {
  return APP_ROLE_VOCABULARY[app].includes(role);
}

/**
 * The page guard's half of an access decision: log it, and say whether the
 * caller must send the user away. Corsac and Pampas had these nine lines
 * verbatim; what stays in each product is where the redirect goes, because a
 * redirect target is product UI and this package holds no routes.
 *
 * `shadow` mode is the reason `wouldDeny` is logged rather than obeyed: an
 * operator confirms zero false positives before switching enforcement on —
 * how Fennec avoided repeating its 2026-08-03 whole-team lockout.
 *
 * The user id, not the address: these lines are frequent and need no PII.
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
