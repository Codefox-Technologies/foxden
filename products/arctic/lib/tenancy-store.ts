import "server-only";
import {
  orgIdForDomain,
  resolveOrgId,
  roleForEmail,
  type OrgUser,
  type TenancyPolicy,
  type TenancyStore,
} from "@codefox/shared/tenancy";
import { dbConfigured } from "./db";
import { domainOf, getUserByEmail, upsertOrgAndUser } from "./tenancy";

/**
 * Arctic's implementation of the shared identity port, over the existing
 * `organizations` / `users` tables. Active only under `RECALL_AUTH_IMPL=shared`
 * (see auth.config.ts); the legacy path never constructs it.
 *
 * The reads and writes are the same ones `lib/tenancy.ts` already performs —
 * this adapts their shape, it does not add a second schema. What it does add is
 * the one branch the shared library has no way to know about: Arctic runs with
 * no database at all in demo / zero-config mode, and identity is synthesized
 * from the address in that mode rather than being absent.
 */

/**
 * The no-DB identity.
 *
 * `derivedStore()` from the shared package looks like the right thing here and
 * is not: its `getUserByEmail` returns `null`, which in a database-backed
 * product means "no such account" but here has to mean "the account is whatever
 * the address says". Returning null costs the JWT its `orgId`, which costs
 * `getSessionCtx()` its context, which 401s every route in the app. So the
 * derive-on-no-DB branch is reproduced here instead of delegated.
 *
 * The org is resolved through the *policy*, exactly as sign-in resolves it, not
 * re-derived from the domain. Sign-in refuses when the account's org differs
 * from the one the address resolves to, so a store that derived it differently
 * would refuse every sign-in it is asked about — an explicitly mapped domain
 * (EXPLICIT_ORG_DOMAINS) would lock itself out on the first attempt. The
 * fallback is Arctic's original derivation, which keeps an already-issued
 * session working even for an address that may no longer sign in (freemail, for
 * instance: newly refused, but not retroactively logged out).
 */
function derivedUser(email: string, policy: TenancyPolicy): OrgUser {
  const orgId = resolveOrgId(email, policy) ?? orgIdForDomain(domainOf(email));
  return { id: "usr_" + orgId, email, orgId, role: roleForEmail(email, policy) };
}

export function dbTenancyStore(policy: TenancyPolicy): TenancyStore {
  return {
    async getUserByEmail(email) {
      if (!dbConfigured()) return derivedUser(email, policy);
      return getUserByEmail(email);
    },

    async provision(input) {
      // Every field the shared layer decided is passed through as authoritative,
      // including on conflict — see `upsertOrgAndUser`. `userId` is absent today
      // (nothing upstream mints ids yet) and carries the auth service's identity
      // id once D1 lands.
      return upsertOrgAndUser(
        { email: input.email, name: input.name, image: input.image },
        { userId: input.userId, orgId: input.orgId, role: input.role }
      );
    },

    // Every row in this table was created by this SSO flow, so a second sign-in
    // must not be refused. Arctic has no password or invite path that could have
    // created a `users` row some *other* identity owns, which is the case the
    // link policy exists to refuse. Fennec, which does have one, answers false.
    isSsoLinked() {
      return true;
    },

    // `getUserBySsoSubject` / `linkSsoSubject` are deliberately NOT implemented:
    // there is no `sso_subject` column to answer them from. The shared sign-in
    // checks for their presence and falls back to resolving by email, which is
    // exactly today's behaviour — whereas stubbing them (a `getUserBySsoSubject`
    // that always returns null) would flip the store to "subject-aware" and make
    // every returning user look like a stranger claiming a taken address, which
    // the link policy then refuses. Absent is the honest answer; a fake one
    // locks the whole app out.

    // No-op until E2. Arctic's sessions are stateless JWTs — there is no session
    // row to delete, and revocation lands as a check on the JWT's claims against
    // the revocation feed (contracts/revocations.ts), not as a write here.
    // Implemented rather than omitted so a caller can tell "nothing to do" from
    // "not supported yet".
    async revokeSessions() {},
  };
}
