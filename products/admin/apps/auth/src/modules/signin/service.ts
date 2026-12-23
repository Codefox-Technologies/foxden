import { and, count, eq, isNull } from "drizzle-orm";
import { isRoleValid } from "@codefox/shared/auth/grants.ts";
import { domainOf, isFreeMailDomain } from "@codefox/shared/tenancy/domains.ts";
import { env } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { appGrants, ssoLinks } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import { grantApp, grantFirstOwner, hasLiveGrant, lockManagementOwners, ownerManagesProducts } from "@/modules/grants/service";
import {
  findBySsoSubject,
  findByEmail,
  linkSsoSubject,
  provisionFromSso,
  type IdentityRow,
} from "@/modules/identities/service";
import { estateClients } from "@/modules/oidc/clients";
import { ensureHomeOrg, getOrg, orgForDomain, type OrgRow } from "@/modules/orgs/service";
import { noteAutoOwner, noteJoinedByDomain } from "@/modules/notifications/writers";
import { applyInvitation, bootstrapAddressIsStillOpen, findPendingInvitationByEmail, mayAttemptSignIn } from "./policy";

export { bootstrapAddressIsStillOpen };
import { noteSignedIn } from "./sign-in-record";

/**
 * The sign-in decision. Each step fails closed, in this order:
 * 1. subject to identity, never email to identity;
 * 2. no identity: an invitation may create one, in the org that invited them;
 * 3. no invitation: domain provisioning, ONLY where the org opted in with `auto_provision`;
 * 4. bootstrap, exactly once, on an empty console;
 * 5. a live `management` grant, or no console.
 * A tagged result, not throws, so every refusal can be read in a log.
 */

/**
 * Handed in only once the provider's own checks have passed (`email_verified`; Entra's tenant, guest and
 * `xms_edov` rules).
 */
export interface SsoIdentity {
  provider: "google" | "entra" | "foxden";
  /** Google `sub`, Entra `oid`, the portal's user id. The identity, never the address. */
  subject: string;
  email: string;
  name: string | null;
  picture: string | null;
}

export type SignInRefusal =
  | "needs_invitation"
  | "org_does_not_auto_provision"
  | "identity_suspended"
  | "org_not_active"
  /** Not an error: most people here never have console access. */
  | "no_console_access"
  /** Refused, never linked on an email match: that is account takeover. */
  | "email_belongs_to_another_account"
  | "invitation_email_mismatch"
  /** Refused at the door, before anything is created. */
  | "domain_not_allowed"
  /** Unknown, already redeemed or expired: one code on purpose, see `consumeSignInLink`. */
  | "email_link_invalid"
  /** The email path never provisions, except the bootstrap administrator on an empty console. */
  | "email_signin_no_identity"
  /** An agent never signs in, by any path, and is never claimed by a first sign-in: that would be a takeover. */
  | "agent_cannot_sign_in";

export type SignInResult =
  | { ok: true; identity: IdentityRow; role: string; bootstrapped: boolean }
  /** Only with `no_console_access`. */
  | { ok: false; refusal: SignInRefusal; detail: string; identity?: IdentityRow };

/**
 * Steps 0 to 3, and nothing more: no bootstrap, no `management` grant. Shared by the console and
 * `/api/authorize`, which each add their own access check, and by every provider, so admission cannot drift.
 */
export type ResolveResult =
  | { ok: true; identity: IdentityRow; org: OrgRow }
  | { ok: false; refusal: SignInRefusal; detail: string };

export async function resolveSsoIdentity(db: Db, sso: SsoIdentity): Promise<ResolveResult> {
  // One person per address: every comparison below is on this form.
  const email = sso.email.trim().toLowerCase();
  const domain = domainOf(email);

  // Step 0. Checked before anything can be created: the step below provisions, and the sign-in URL is public.
  const admission = await mayAttemptSignIn(db, email);
  if (!admission.allowed) {
    return {
      ok: false,
      refusal: "domain_not_allowed",
      detail: `@${domain} is not admitted here, and ${email} holds no invitation or identity.`,
    };
  }

  // Step 1. An email match is never enough: an address reassigned to a new hire would hand them the previous
  // holder's grants.
  let identity = await findBySsoSubject(db, sso.provider, sso.subject);

  if (!identity) {
    const created = await createIdentityForNewSubject(db, sso, email, domain);
    if (!created.ok) return created;
    identity = created.identity;
  } else {
    // The org is deliberately not derived from the address again: moving between organizations is a decision, not
    // a consequence of an email change.
    identity = await provisionFromSso(db, {
      email,
      name: sso.name,
      image: sso.picture,
      orgId: identity.orgId,
      provider: sso.provider,
      subject: sso.subject,
    });
  }

  // Unreachable while `linkSsoSubject` refuses agents, and kept in case it ever does not.
  if (identity.kind === "agent") return agentRefusal(email);

  if (identity.status !== "active") {
    return {
      ok: false,
      refusal: "identity_suspended",
      detail: "this identity is suspended.",
    };
  }

  const org = await getOrg(db, identity.orgId);
  if (!org || org.status !== "active") {
    return {
      ok: false,
      refusal: "org_not_active",
      detail: `organization ${identity.orgId} is ${org?.status ?? "missing"}.`,
    };
  }

  // The proof that this server's provider sign-in works, which the setup link's window waits for
  // (`setup-link.ts`).
  await noteSignedIn(db, identity.id, sso.provider);

  return { ok: true, identity, org };
}

/** Only the home org, only its own domain, and never a free-mail one (see the comment at the call). */
export function autoGrantsHomeStaff(org: Pick<OrgRow, "kind" | "domain">, domain: string): boolean {
  return org.kind === "home" && Boolean(org.domain) && domain === org.domain && !isFreeMailDomain(domain);
}

export async function signInWithSso(db: Db, sso: SsoIdentity): Promise<SignInResult> {
  const resolved = await resolveSsoIdentity(db, sso);
  if (!resolved.ok) return resolved;
  const { identity, org } = resolved;
  const email = identity.email;
  const domain = domainOf(email);

  // Step 4. Granting `management` requires `management`, so the console mints its own first admin.
  const bootstrapped = await bootstrapIfFirstRun(db, identity);

  // Step 5. Holding an identity is not console access.
  // The one exception, only while the console has no Owner at all: an address on the home org's own domain
  // becomes the Owner. Never once there is one, because an Owner manages every product. Gated on `identity.orgId
  // === org.id`, so a client-org identity sharing the domain string never gets it.
  // Never on a free-mail domain, or every Gmail account would be an Owner: there only `bootstrapIfFirstRun`
  // names one.
  let grant = await hasLiveGrant(db, identity.id, "management");
  const firstOwner =
    !grant && autoGrantsHomeStaff(org, domain)
      ? await grantFirstOwner(db, { identityId: identity.id, app: "management", role: "owner", actorIdentityId: null })
      : null;
  if (firstOwner) {
    await writeAudit(db, {
      actorIdentityId: null,
      action: "identity.auto_granted_management",
      entityType: "identity",
      entityId: identity.id,
      after: { email: identity.email, via: "home_org_domain_auto_admin" },
    });
    await ownerManagesProducts(db, { identityId: identity.id, actorIdentityId: null });
    grant = await hasLiveGrant(db, identity.id, "management");
    await noteAutoOwner(db, identity);
  }
  if (!grant) {
    return {
      ok: false,
      refusal: "no_console_access",
      detail: `${email} has no management grant.`,
      identity,
    };
  }

  return { ok: true, identity, role: grant.role, bootstrapped };
}

/** Steps 2 and 3. `email` is already normalized. */
async function createIdentityForNewSubject(
  db: Db,
  sso: SsoIdentity,
  email: string,
  domain: string,
): Promise<{ ok: true; identity: IdentityRow } | { ok: false; refusal: SignInRefusal; detail: string }> {
  // An address in use by another subject is refused outright: linking on an email match turns any upstream
  // verification weakness into takeover of an admin.
  // **Unless the identity has no provider link at all** (made by an administrator or the importer): there is
  // nothing to take over, and a *verified* matching address is the proof the email path accepts too. An identity
  // with any provider link is still refused, so this never moves a binding or adds a second one.
  const existing = await findByEmail(db, email);
  if (existing) {
    // An agent has no link, but it is not unclaimed: nobody's verified account may step into its address.
    if (existing.kind === "agent") return agentRefusal(email);

    const links = await countSsoLinks(db, existing.id);
    if (links > 0) {
      return {
        ok: false,
        refusal: "email_belongs_to_another_account",
        detail:
          `an identity for ${email} already exists and is bound to a different sign-in account. ` +
          "An Owner must link it deliberately.",
      };
    }

    await linkSsoSubject(db, existing.id, sso.provider, sso.subject, null);
    await writeAudit(db, {
      actorIdentityId: null,
      action: "identity.sso_claimed",
      entityType: "identity",
      entityId: existing.id,
      after: { email, provider: sso.provider, via: "first_signin_of_unlinked_identity" },
    });
    return { ok: true, identity: existing };
  }

  // Step 2. An invitation names the person and the org, so it is checked before any domain rule.
  const pending = await findPendingInvitationByEmail(db, email);
  if (pending) {
    // Before anything is written: an invitation to an org suspended since must stay open, not be used up by a
    // sign-in that is then refused.
    const invitingOrg = await getOrg(db, pending.orgId);
    if (!invitingOrg || invitingOrg.status !== "active") {
      return {
        ok: false,
        refusal: "org_not_active",
        detail: `organization ${pending.orgId} is ${invitingOrg?.status ?? "missing"}.`,
      };
    }
    const identity = await provisionFromSso(db, {
      email,
      name: sso.name || pending.name,
      image: sso.picture,
      orgId: pending.orgId,
      provider: sso.provider,
      subject: sso.subject,
    });

    await applyInvitation(db, pending.id, identity.id, email);

    return { ok: true, identity };
  }

  // Step 3. `ensureHomeOrg` runs first, seeded with the *bootstrap admin's* domain: with no domain the home org
  // would match no address. The bootstrap address itself is the company's own whatever its domain, while it is open.
  const bootstrapEmail = env().BOOTSTRAP_ADMIN_EMAIL;
  const home = await ensureHomeOrg(db, bootstrapEmail ? domainOf(bootstrapEmail) : null);
  const bootstrap = await bootstrapAddressIsStillOpen(db, email);

  const org = bootstrap ? home : await orgForDomain(db, domain);

  if (!org) {
    return {
      ok: false,
      refusal: "needs_invitation",
      detail:
        `@${domain} maps to no organization. A freemail address, or a domain nobody has ` +
        "claimed yet: either way this person needs an invitation.",
    };
  }

  // A domain mapping does not admit anybody: `auto_provision` does, and it is false by default. The one address
  // admitted by name is the bootstrap one, while nobody holds access to Admin yet.
  if (!admitsNewAccount(org, bootstrap)) {
    return {
      ok: false,
      refusal: "org_does_not_auto_provision",
      detail:
        `@${domain} maps to ${org.id}, which admits invited addresses only. ` +
        "Issue an invitation, or turn on auto-provisioning for that organization.",
    };
  }
  if (org.status !== "active") {
    return {
      ok: false,
      refusal: "org_not_active",
      detail: `organization ${org.id} is ${org.status}.`,
    };
  }

  const identity = await provisionFromSso(db, {
    email,
    name: sso.name,
    image: sso.picture,
    orgId: org.id,
    provider: sso.provider,
    subject: sso.subject,
  });
  // The first owner joined by name. Home staff are told about once, as the owner they are made a step later
  // (`noteAutoOwner`), not twice.
  if (!bootstrap && !autoGrantsHomeStaff(org, domain)) await noteJoinedByDomain(db, identity);
  return { ok: true, identity };
}

/**
 * Yes where the org lets anyone on its domain join; in the home org alone, also for the bootstrap address
 * while it is still open.
 */
export function admitsNewAccount(org: Pick<OrgRow, "kind" | "autoProvision">, bootstrapOpen: boolean): boolean {
  return org.autoProvision || (org.kind === "home" && bootstrapOpen);
}


/**
 * Grants `management` to the first admin, once. **All three conditions are required:**
 * - `BOOTSTRAP_ADMIN_EMAIL` matches exactly, or whoever signs in first becomes the administrator;
 * - no live `management` grant exists anywhere, which makes the variable inert afterwards;
 * - the identity is in the home org (`grantApp` would refuse too, but by throwing on a login path).
 */
export async function bootstrapIfFirstRun(db: Db, identity: IdentityRow): Promise<boolean> {
  const configured = env().BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
  if (!configured || configured !== identity.email) return false;
  if (identity.orgId !== env().HOME_ORG_ID) return false;

  // Under the management lock, so two first sign-ins at once make one Owner: the second waits, finds the grant
  // and is signed in by it.
  const won = await db.transaction(async (tx) => {
    await lockManagementOwners(tx);
    const [existing] = await tx
      .select({ total: count() })
      .from(appGrants)
      .where(and(eq(appGrants.app, "management"), isNull(appGrants.revokedAt)));
    if ((existing?.total ?? 0) > 0) return false;
    await grantApp(tx, {
      identityId: identity.id,
      app: "management",
      role: "owner",
      actorIdentityId: null,
    });
    return true;
  });
  if (!won) return false;

  // These products delegate sign-in here, and an issuer with no grants refuses everyone. `admin` is each
  // product's own word, never a mapping of `owner`. Once only, like the grant above.
  for (const client of estateClients()) {
    if (!isRoleValid(client.app, "admin") || (await hasLiveGrant(db, identity.id, client.app))) continue;
    await grantApp(db, { identityId: identity.id, app: client.app, role: "admin", actorIdentityId: null });
  }

  await writeAudit(db, {
    actorIdentityId: null,
    action: "console.bootstrapped",
    entityType: "identity",
    entityId: identity.id,
    after: { email: identity.email, via: "BOOTSTRAP_ADMIN_EMAIL" },
  });

  return true;
}

/** Beside the codes, so a code without its message is a type error. Each says what the person should *do*. */
export const REFUSAL_COPY: Record<SignInRefusal, { title: string; body: string }> = {
  needs_invitation: {
    title: "You need an invitation",
    body: "Your email address is not on this workspace's domain. Ask an Owner to invite you.",
  },
  org_does_not_auto_provision: {
    title: "This workspace is invite-only",
    body: "Your email domain is recognised, but nobody joins without an invitation. Ask an Owner for one.",
  },
  identity_suspended: {
    title: "This account is suspended",
    body: "An Owner has suspended this account. Contact them to have it reinstated.",
  },
  org_not_active: {
    title: "This workspace is inactive",
    body: "This workspace has been suspended or closed, so its accounts cannot sign in.",
  },
  no_console_access: {
    title: "That page is for Owners",
    body: "Your own apps are open to you as before.",
  },
  email_belongs_to_another_account: {
    title: "That address is already in use",
    body: "An account with this email exists but is linked to a different Google or Microsoft account. An Owner has to link them deliberately.",
  },
  invitation_email_mismatch: {
    title: "Wrong account for this invitation",
    body: "The invitation was issued to a different address. Sign in with the one it names.",
  },
  domain_not_allowed: {
    title: "This console is not open to that address",
    body: "This console is for the workspace's own people and invited guests. If you were expecting access, ask for an invitation: the link it gives you is what admits you.",
  },
  email_link_invalid: {
    title: "That sign-in link no longer works",
    body: "Email links work once and expire after ten minutes. Request a new one below.",
  },
  email_signin_no_identity: {
    title: "No account for that address",
    body: "Email sign-in only works for accounts that already exist here: it can't create one. Ask an Owner to invite you, then sign in with Google or Microsoft.",
  },
  agent_cannot_sign_in: {
    title: "That address belongs to an agent",
    body: "Agents reach Codefox through a key an Owner issued, never by signing in. Sign in with your own account.",
  },
};

/** One refusal for an agent's address, on every sign-in path. */
export function agentRefusal(email: string): { ok: false; refusal: SignInRefusal; detail: string } {
  return {
    ok: false,
    refusal: "agent_cannot_sign_in",
    detail: `${email} is an agent identity; an agent never signs in and is never claimed by a sign-in.`,
  };
}

/** Zero means nothing can be taken over by binding one: see `createIdentityForNewSubject`. */
async function countSsoLinks(db: DbOrTx, identityId: string): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(ssoLinks)
    .where(eq(ssoLinks.identityId, identityId));
  return row?.total ?? 0;
}
