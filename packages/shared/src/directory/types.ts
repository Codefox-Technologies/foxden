/**
 * A customer's directory, read once, in one provider-neutral shape.
 *
 * Both readers (`graph.ts` for Microsoft Entra ID, `google.ts` for Google
 * Workspace) produce exactly this, and the planner (`plan.ts`) reads nothing
 * else — so a consumer that syncs from either provider has one code path.
 *
 * A snapshot is self-consistent by construction: emails and domains are
 * normalised (trim + lowercase), and a group's `memberSubjects` names only
 * subjects that appear in `users`. Guests and people outside the directory are
 * dropped by the reader, never by the planner.
 */

export type DirectoryProvider = "google" | "entra";

export interface DirectoryUser {
  /**
   * The provider's immutable user id: Google's user id (the same value as the
   * OIDC `sub`), Entra's object id (`oid`). Emails change; this does not.
   */
  subject: string;
  /** Trimmed and lowercased. */
  email: string;
  name: string;
  /** False when the account is disabled (Entra) or suspended/archived (Google). */
  active: boolean;
}

export interface DirectoryGroup {
  id: string;
  name: string;
  /** Transitive membership: users in nested groups are listed here too. */
  memberSubjects: string[];
}

export interface DirectorySnapshot {
  provider: DirectoryProvider;
  /** Entra tenant id, or Google customer id. */
  tenantId: string;
  /** Domains the tenant has proved it owns, lowercased. */
  verifiedDomains: string[];
  users: DirectoryUser[];
  groups: DirectoryGroup[];
}

/**
 * A directory read that failed. Carries the HTTP status and, when the provider
 * sent one, its code-shaped error (`Authorization_RequestDenied`,
 * `invalid_client`, `PERMISSION_DENIED`) — never a response body, which can
 * echo directory content into a log line.
 */
export class DirectoryReadError extends Error {
  constructor(
    readonly what: string,
    readonly status: number,
    readonly code: string | null,
  ) {
    super(`${what} failed: HTTP ${status}${code ? ` (${code})` : ""}`);
    this.name = "DirectoryReadError";
  }
}
