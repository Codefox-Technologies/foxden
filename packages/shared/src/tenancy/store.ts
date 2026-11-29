/**
 * The persistence port for identity: shared code owns the decisions, each product its own schema
 * ("nobody reads another product's database"). All async so sync SQLite and async Postgres both fit.
 */

import type { OrgRole, OrgUser } from "./domains.ts";
// Type-only: `/tenancy` has no peer deps; tests/grants.test.ts fails if this becomes a value import.
import type { AppId } from "../contracts/events.ts";

export interface ProvisionInput {
  email: string;
  name?: string | null;
  image?: string | null;
  orgId: string;
  orgDomain: string;
  orgName: string;
  role: OrgRole;
  /** Set when resolved by SSO subject: update that row (email included); matching on email would fork an account. */
  userId?: string;
}

/**
 * A store's refusal of one person, as opposed to a failure. `createAuth` turns it into a refused
 * sign-in (AccessDenied); any other error thrown by `provision` is still a failure.
 */
export class ProvisionRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProvisionRefused";
  }
}

/** `store.provision`, or null when the store refused this person (`ProvisionRefused`). */
export async function provisionOrRefuse(store: TenancyStore, input: ProvisionInput): Promise<OrgUser | null> {
  try {
    return await store.provision(input);
  } catch (e) {
    if (e instanceof ProvisionRefused) return null;
    throw e;
  }
}

/**
 * Members beyond `getUserByEmail` / `provision` are optional for older stores.
 * Where SSO subjects are persisted, the subject is the identity: an email match may block a sign-in, never grant one.
 */
export interface TenancyStore {
  getUserByEmail(email: string): Promise<OrgUser | null>;

  /**
   * Create the org if absent and upsert the user; must be idempotent (runs on every sign-in).
   * Must NOT silently attach an SSO identity to a pre-existing local account — see `linkPolicy`.
   * Throw `ProvisionRefused` to refuse this person (a sign-in answers AccessDenied, not a 500).
   */
  provision(input: ProvisionInput): Promise<OrgUser>;

  /** Any product with a second auth path MUST implement this; when absent every existing account counts as linked. See `LinkPolicy`. */
  isSsoLinked?(user: OrgUser): Promise<boolean> | boolean;

  /** Authoritative lookup, consulted before email; implementing it disables email-linking by design. */
  getUserBySsoSubject?(provider: string, subject: string): Promise<OrgUser | null>;

  /** Bind `(provider, subject)` after an email-path grant; must throw if the user is bound to a different subject. */
  linkSsoSubject?(userId: string, provider: string, subject: string): Promise<void>;

  /** Invalidate every server-side session; stateless-JWT products may no-op, saying so in a comment. */
  revokeSessions?(userId: string): Promise<void>;
}

/**
 * One identity's access to one app, as stored — a window, not a boolean; `evaluateAccess` reads it.
 * `role` is verbatim per app and never mapped across apps: a mapping would be a privilege-escalation bug.
 */
export interface AppGrant {
  app: AppId;
  role: string;
  grantedAt: string;
  revokedAt: string | null;
  /** ISO-8601 or null. Lets the app deny on its own clock rather than fail open until `grant_expired` arrives. */
  expiresAt?: string | null;
}

/** Implemented by the identity service only; products must not query it per request (grants arrive in the login assertion). */
export interface AppGrantStore {
  /** The current grant, expired or revoked included, or null; `evaluateAccess` judges it. */
  getGrant(subject: string, app: AppId): Promise<AppGrant | null>;
}

/** No-database store (Arctic demo mode). Never use where a product has real tenants. */
export function derivedStore(): TenancyStore {
  return {
    async getUserByEmail() {
      return null;
    },
    async provision(input) {
      return {
        id: "usr_" + input.orgId,
        email: input.email,
        name: input.name ?? null,
        image: input.image ?? null,
        orgId: input.orgId,
        role: input.role,
      } satisfies OrgUser;
    },
  };
}
