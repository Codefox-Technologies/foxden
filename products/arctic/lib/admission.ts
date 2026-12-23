import { admitMember, OrgDomainMismatch, upsertOrgAndUser, upsertPersonalWorkspaceUser, getUserByEmail, isAdminEmail, type AppUser } from "@/lib/tenancy";
import { isPlaygroundWorkspaceId, playgroundOn } from "@/lib/playground";
import { seedPlaygroundWorkspace } from "@/lib/playground-seed";
import { decideAccess } from "@/lib/access";
import { admissionMode } from "@/lib/deployment";
import { dbConfigured } from "@/lib/db";
import { isAgentAddress, isDeactivated, claimInviteForEmail } from "@/lib/members";

/**
 * Every sign-in path calls this once a provider has vouched for an address, so no check can go missing from
 * one of them. The domain allowlist is not here: it is about public identity providers, and each caller
 * applies it, or not, first.
 * `reportLink` runs before the refusals, because a refused person is still a linked one, and it is
 * best-effort: a console that is down must never stop a sign-in. Under `ARCTIC_ADMISSION=members`,
 * `admitMember` creates nobody this box has not invited, and refuses before `reportLink`.
 */
type AdmissionRefusal = "access_denied" | "deactivated" | "not_member";

export type Admission = { ok: true; user: AppUser } | { ok: false; reason: AdmissionRefusal };

export interface AdmissionIdentity {
  /** From a verified Codefox assertion, never a browser field. */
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
    // The email's org id already belongs to another domain: refused like any other stranger.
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
    // On the playground each person has a workspace of their own, named by its issuer. Without a workspace id of
    // that shape there is no way in, rather than an org shared with strangers.
    if (!isPlaygroundWorkspaceId(identity.orgId)) {
      console.warn("[admission] denied playground sign-in: no personal workspace id in the assertion");
      return { ok: false, reason: "access_denied" };
    }
    user = await upsertPersonalWorkspaceUser(profile, identity.orgId);
    await seedPlaygroundWorkspace(user.orgId, user.id).catch((e) => console.warn("[playground] seeding the sample meetings failed", e));
  } else if (admissionMode() === "members") {
    const member = await admitMember(profile);
    if (!member) {
      console.warn("[admission] denied sign-in: not a member and no live invitation");
      return { ok: false, reason: "not_member" };
    }
    user = member;
  } else {
    // Somebody with an account keeps its organisation and role: deriving them from the domain again would make a
    // second organisation.
    const existing = await getUserByEmail(profile.email);
    if (existing && dbConfigured()) {
      user = await upsertOrgAndUser(profile, { orgId: existing.orgId, role: existing.role, preserveExistingMembership: true });
    } else if (identity.orgId && !existing) {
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
