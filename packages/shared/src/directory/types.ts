/**
 * A customer's directory in one provider-neutral shape. The reader normalises emails and domains, drops guests,
 * and puts in `memberSubjects` only subjects that appear in `users`; the planner relies on it.
 */

export type DirectoryProvider = "google" | "entra";

export interface DirectoryUser {
  /** The provider's immutable user id: Google's `sub`, Entra's `oid`. Emails change; this does not. */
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
 * Carries the HTTP status and a code-shaped error, never a response body, which can echo directory content into a
 * log line.
 */
export class DirectoryReadError extends Error {
  readonly what: string;
  readonly status: number;
  readonly code: string | null;
  constructor(
    what: string,
    status: number,
    code: string | null,
  ) {
    super(`${what} failed: HTTP ${status}${code ? ` (${code})` : ""}`);
    this.what = what;
    this.status = status;
    this.code = code;
    this.name = "DirectoryReadError";
  }
}
