/**
 * External-directory mode: who is in this organization is decided somewhere
 * else, and this install does not pretend otherwise.
 *
 * The case that made it: Acme meet (`meet.acme.ai`). Acme's people already
 * have one identity and one admin screen (AcmeCRM's admin at
 * `acme.ai/admin/users`), and admission to Meet is the `meet` role granted
 * there, enforced by Acme Identity (AcmeCRM's own OIDC provider at
 * `id.acme.ai`) at its /authorize before Arctic ever sees the person
 * (`pmc/docs/ops/identity.md`). Left alone, the People page would keep
 * offering a second, competing set of doors: an invitation that a person
 * without the role still cannot use, a "deactivate" that the next grant in
 * Acme Auth quietly overrides, and a list of pending invitations nobody is
 * meant to send. One directory, or two that disagree.
 *
 * So one variable, `MEMBERSHIP_ADMIN_URL`, names the place membership is
 * managed, and while it is set this install:
 *
 *  - refuses invitations, invitation revocations and (de)activation — on the
 *    settings routes, on the People panel and over MCP — with a sentence that
 *    says where to go instead;
 *  - keeps the in-app `admin` role local. Arctic admin means "may connect the
 *    bot account and edit the workspace"; it is a fact about this product, not
 *    about the platform, and the platform's own admin tier is a different
 *    thing (its operator wildcard). Promote / demote stays on the People page;
 *  - keeps the row the sign-in provisions, so the People page still shows who
 *    has signed in and when, and every existing visibility rule still has a
 *    user id to hang off;
 *  - shortens its session (`EXTERNAL_DIRECTORY_SESSION_MAX_AGE_SECONDS`), an
 *    absolute day from sign-in (`sessionPastExternalDirectoryLimit`), not a
 *    sliding one. Arctic's JWT does not go back to the identity provider until it expires,
 *    so with the default 30 days a revoke in the directory would take a month
 *    to reach an open session — and the local "deactivate" that used to cover
 *    that gap is exactly what this mode removes. A day is the compromise: the
 *    renewal is a redirect through the identity provider, silent while its
 *    own session lives, and the directory's gate runs again on every one of
 *    them.
 *
 * Unset, byte-identical to before: an install that never set the variable
 * cannot tell this module is here. Same discipline as `lib/deployment.ts` —
 * the value is read as given (trimmed), and anything that is not an http(s)
 * URL is refused at startup by `collectConfigIssues` rather than half-enabling
 * a mode with a link nobody can follow.
 */

export const MEMBERSHIP_ADMIN_URL_KEY = "MEMBERSHIP_ADMIN_URL";

/** One day. The renewal goes back through the identity provider. */
export const EXTERNAL_DIRECTORY_SESSION_MAX_AGE_SECONDS = 24 * 60 * 60;

/**
 * Has a session outlived the day it gets under an external directory?
 *
 * Counted from sign-in (`authedAt`, stamped by `auth.ts`), not from the last
 * request: Auth.js re-issues a JWT session's cookie on every request, so its
 * own `maxAge` is a sliding window and a person who keeps the tab busy would
 * never go back through the identity provider, where a revoked grant is
 * refused. A session with no sign-in time predates the stamp and counts as
 * expired, or it would never end.
 */
export function sessionPastExternalDirectoryLimit(authedAt: unknown, now: number = Date.now()): boolean {
  if (typeof authedAt !== "number" || !Number.isFinite(authedAt)) return true;
  return now - authedAt > EXTERNAL_DIRECTORY_SESSION_MAX_AGE_SECONDS * 1000;
}

export interface ExternalDirectory {
  /** Where an admin manages who is in — rendered as the link on the People page. */
  adminUrl: string;
}

export function externalDirectory(
  env: Record<string, string | undefined> = process.env,
): ExternalDirectory | null {
  const raw = env[MEMBERSHIP_ADMIN_URL_KEY]?.trim();
  if (!raw) return null;
  return { adminUrl: raw };
}

/** The startup complaint for a value that is set but is not a URL, or null. */
export function externalDirectoryIssue(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const dir = externalDirectory(env);
  if (!dir) return null;
  let parsed: URL;
  try {
    parsed = new URL(dir.adminUrl);
  } catch {
    return `${MEMBERSHIP_ADMIN_URL_KEY} is set but is not a URL: ${JSON.stringify(dir.adminUrl)}`;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return `${MEMBERSHIP_ADMIN_URL_KEY} must be an http(s) URL, got ${parsed.protocol}`;
  }
  return null;
}

/**
 * The one sentence every refused door says. Names the place rather than the
 * product, because the variable is the only thing this install knows about it.
 */
export function externalDirectoryRefusal(dir: ExternalDirectory): string {
  return `Who can use this workspace is managed outside it, at ${dir.adminUrl}. Invite, activate and deactivate people there.`;
}
