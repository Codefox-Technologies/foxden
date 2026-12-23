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
 * Used only under `RECALL_AUTH_IMPL=shared`. The same reads and writes as `lib/tenancy.ts`, plus the case the
 * shared library cannot know: with no database the identity is made from the address.
 */

/**
 * Without a database null would mean "no such account" and lock everyone out, so the identity is derived. The
 * org comes from the policy, as at sign-in, or an explicitly mapped domain would refuse itself; the fallback
 * keeps an issued session working for an address that may no longer sign in.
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
      // Written as decided by the shared layer, on conflict too. `userId` is absent today.
      return upsertOrgAndUser(
        { email: input.email, name: input.name, image: input.image },
        { userId: input.userId, orgId: input.orgId, role: input.role }
      );
    },

    // Every row here came from this sign-in flow, so a second sign-in must not be refused.
    isSsoLinked() {
      return true;
    },

    // `getUserBySsoSubject` and `linkSsoSubject` are left out on purpose: there is no `sso_subject` column. Stubs
    // that return null would make every returning user look like a stranger claiming a taken address, and lock
    // everyone out.

    // Nothing to delete: sessions are stateless JWTs, checked on read.
    async revokeSessions() {},
  };
}
