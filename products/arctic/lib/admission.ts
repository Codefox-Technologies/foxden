import { admitMember, OrgDomainMismatch, upsertOrgAndUser, upsertPersonalWorkspaceUser, getUserByEmail, isAdminEmail, type AppUser } from "@/lib/tenancy";
import { isPlaygroundWorkspaceId, playgroundOn } from "@/lib/playground";
import { seedPlaygroundWorkspace } from "@/lib/playground-seed";
import { decideAccess } from "@/lib/access";
import { admissionMode } from "@/lib/deployment";
import { isAgentAddress, isDeactivated, claimInviteForEmail } from "@/lib/members";

/**
 * The one decision every sign-in path makes once an identity provider has
 * vouched for an address: find-or-create the tenant and user, tell the
 * console which Arctic user this identity is, then refuse anyone the console
 * has revoked or an admin has switched off.
 *
 * Two callers, on purpose one function. `auth.ts`'s legacy `signIn` callback
 * (Google and OIDC, through Auth.js) and the Codefox Auth callback
 * (`lib/codefox-sso.ts`, which mints the Auth.js session itself) used to be
 * the same eleven lines twice — and the second copy is where a check goes
 * missing. The domain allowlist is deliberately NOT here: it is a policy
 * about which addresses may reach Arctic *through a public identity
 * provider*, and the Codefox leg has already had that decided by the console's
 * grant. Each caller applies it, or not, before calling this.
 *
 * `reportLink` tells the console which Arctic user this identity is, so a
 * grant minted before the account existed stops pointing at an `unlinked:`
 * sentinel. It is the caller's because the two legs hold different handles:
 * Google's `sub` goes to the subject-based `/api/apps/link`
 * (`lib/access.ts`'s `reportIdentityLink`), while the Codefox leg holds the console's own
 * identity id and posts `/api/link`. Best-effort by construction either way —
 * a console that is down must never be able to stop somebody signing into
 * Arctic — which is why it runs before, not after, the refusals below: a
 * refused person is still a linked one.
 *
 * Under invite-only admission (`ARCTIC_ADMISSION=members`, see
 * `admissionMode`) the find-or-create step is `admitMember` instead, which
 * creates nobody this box has not invited. Its refusal comes before
 * `reportLink`, because there is no Arctic user to link. Foxden Cloud relies
 * on this: its issuer confirms who a person is for any Cloud account, and this
 * is where the workspace decides whether it wants them.
 */
export type AdmissionRefusal = "access_denied" | "deactivated" | "not_member";

export type Admission = { ok: true; user: AppUser } | { ok: false; reason: AdmissionRefusal };

export interface AdmissionIdentity {
  /** Organization from a verified Codefox assertion, never a browser field. */
  orgId?: string;
  email: string;
  name?: string | null;
  image?: string | null;
}

export async function admitIdentity(
  identity: AdmissionIdentity,
  reportLink: (userId: string) => Promise<void>,
): Promise<Admission> {
  try {
    return await admit(identity, reportLink);
  } catch (e) {
    // The email's derived org id already belongs to another domain
    // (`foo-bar.com` against `foo.bar.com`): refused like any other stranger.
    if (e instanceof OrgDomainMismatch) {
      console.warn(`[admission] denied sign-in: ${e.message}`);
      return { ok: false, reason: "access_denied" };
    }
    throw e;
  }
}

async function admit(
  identity: AdmissionIdentity,
  reportLink: (userId: string) => Promise<void>,
): Promise<Admission> {
  const profile = {
    email: identity.email,
    name: identity.name ?? null,
    image: identity.image ?? null,
  };
  // Before find-or-create, which would otherwise rewrite the agent's row.
  if (await isAgentAddress(profile.email)) {
    console.warn("[admission] denied sign-in: the address belongs to an agent");
    return { ok: false, reason: "access_denied" };
  }
  let user: AppUser;
  if (playgroundOn()) {
    // The playground (lib/playground.ts): each person their own workspace,
    // named by Cloud's playground issuer. No workspace id of that shape (a
    // Google or OIDC leg, which the playground never registers, or any other
    // issuer) is no way in, rather than a domain org shared with strangers.
    if (!isPlaygroundWorkspaceId(identity.orgId)) {
      console.warn("[admission] denied playground sign-in: no personal workspace id in the assertion");
      return { ok: false, reason: "access_denied" };
    }
    user = await upsertPersonalWorkspaceUser(profile, identity.orgId);
    // Every sign-in asks and the seed answers once a day (lib/playground-seed.ts), so the schedule has a today.
    await seedPlaygroundWorkspace(user.orgId, user.id).catch((e) => console.warn("[playground] seeding the sample meetings failed", e));
  } else if (admissionMode() === "members") {
    const member = await admitMember(profile);
    if (!member) {
      console.warn("[admission] denied sign-in: not a member and no live invitation");
      return { ok: false, reason: "not_member" };
    }
    user = member;
  } else {
    const existing = identity.orgId ? await getUserByEmail(profile.email) : null;
    if (identity.orgId && !existing) {
      const invitedRole = await claimInviteForEmail(identity.orgId, profile.email.toLowerCase());
      user = await upsertOrgAndUser(profile, {
        orgId: identity.orgId,
        role: invitedRole ?? (isAdminEmail(profile.email) ? "admin" : "member"),
        preserveExistingMembership: true,
      });
    } else {
      user = await upsertOrgAndUser(profile);
    }
  }
  await reportLink(user.id);

  const decision = await decideAccess(user.id);
  if (!decision.allow) {
    console.warn(`[access] denied sign-in for ${user.id}: ${decision.reason}`);
    return { ok: false, reason: "access_denied" };
  }

  if (await isDeactivated(user.id)) {
    console.warn(`[members] denied sign-in for ${user.id}: account is deactivated`);
    return { ok: false, reason: "deactivated" };
  }
  return { ok: true, user };
}
