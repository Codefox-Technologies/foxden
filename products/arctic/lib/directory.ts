/**
 * With `MEMBERSHIP_ADMIN_URL` set, who is in the organization is decided there. This install then refuses
 * invitations and (de)activation, saying where to go instead; keeps its own `admin` role, which is only about
 * this product; still keeps a row per person; and ends a session a day after sign-in, because a revoke there
 * is seen only when the person goes back through the identity provider.
 */

export const MEMBERSHIP_ADMIN_URL_KEY = "MEMBERSHIP_ADMIN_URL";

/** The renewal goes back through the identity provider. */
export const EXTERNAL_DIRECTORY_SESSION_MAX_AGE_SECONDS = 24 * 60 * 60;

/**
 * Counted from sign-in: Auth.js re-issues the cookie on every request, so a busy tab would otherwise never go
 * back to the provider. A session with no sign-in time counts as expired.
 */
export function sessionPastExternalDirectoryLimit(authedAt: unknown, now: number = Date.now()): boolean {
  if (typeof authedAt !== "number" || !Number.isFinite(authedAt)) return true;
  return now - authedAt > EXTERNAL_DIRECTORY_SESSION_MAX_AGE_SECONDS * 1000;
}

export interface ExternalDirectory {
  adminUrl: string;
}

export function externalDirectory(
  env: Record<string, string | undefined> = process.env,
): ExternalDirectory | null {
  const raw = env[MEMBERSHIP_ADMIN_URL_KEY]?.trim();
  if (!raw) return null;
  return { adminUrl: raw };
}

/** Null when it is fine. */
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

/** Names the place, because the URL is all this install knows about it. */
export function externalDirectoryRefusal(dir: ExternalDirectory): string {
  return `Who can use this workspace is managed outside it, at ${dir.adminUrl}. Invite, activate and deactivate people there.`;
}
