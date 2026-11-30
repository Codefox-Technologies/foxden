import { and, count, eq, isNull } from "drizzle-orm";
import { isRoleValid } from "@codefox/shared/auth/grants.ts";
import { domainOf, isFreeMailDomain } from "@codefox/shared/tenancy/domains.ts";
import { env } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { appGrants, ssoLinks } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import { grantApp, grantFirstOwner, hasLiveGrant, ownerManagesProducts } from "@/modules/grants/service";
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
import { applyInvitation, findPendingInvitationByEmail, mayAttemptSignIn } from "./policy";
import { noteSignedIn } from "./sign-in-record";

/**
 * The sign-in decision for the console itself — everything between "Google (or
 * Microsoft) says this is alice@codefox.ai" and "there is a session cookie".
 *
 * It is written as one function returning a tagged result rather than a chain
 * of throws because every refusal below is a thing an operator has to be able
 * to read in a log and act on. "Sign-in failed" is the outcome that makes an
 * onboarding problem indistinguishable from a misconfiguration.
 *
 * The order is deliberate and each step fails closed:
 *
 *   1. subject → identity  (never email → identity: see invariant note below)
 *   2. no identity? an invitation may create one, in the org that invited them
 *   3. no invitation? domain-derived provisioning, but ONLY where the org has
 *      opted in with `auto_provision`
 *   4. bootstrap, exactly once, on an empty console
 *   5. a live `management` grant, or no console for you
 */

/**
 * A verified identity from either provider — what both callbacks hand in once
 * the provider's own checks (`email_verified`; Entra's tenant, guest and
 * `xms_edov` rules) have passed. Google's `OidcIdentity` satisfies it as is.
 */
export interface SsoIdentity {
  /** `sso_links.provider`. */
  provider: "google" | "entra";
  /** Google `sub`, Entra `oid`. The identity — never the address. */
  subject: string;
  email: string;
  name: string | null;
  picture: string | null;
}

export type SignInRefusal =
  /** The provider account is bound to no identity and nothing may create one. */
  | "needs_invitation"
  /** The address' domain maps to an org that does not auto-provision. */
  | "org_does_not_auto_provision"
  /** The identity exists but is suspended. */
  | "identity_suspended"
  /** Their org is suspended or offboarded. */
  | "org_not_active"
  /** Signed in fine, but holds no `management` grant. Not an error — most
   *  people in this database will never have console access. */
  | "no_console_access"
  /** An identity with this address exists and is bound to a different subject.
   *  Refused, never linked on an email match — that is account takeover. */
  | "email_belongs_to_another_account"
  /** The invitation named a different address than the one that signed in. */
  | "invitation_email_mismatch"
  /** The address is on no domain this console admits, holds no invitation, and
   *  has no identity here. Refused at the door, before anything is created. */
  | "domain_not_allowed"
  /** An email sign-in link that is unknown, already redeemed, or expired. The
   *  three are one code deliberately — see `consumeSignInLink`. */
  | "email_link_invalid"
  /** A redeemed link for an address with no identity here. The email path never
   *  provisions, except the bootstrap administrator on an empty console. */
  | "email_signin_no_identity"
  /** The address belongs to an agent. An agent never signs in, by any path,
   *  and is never claimed by a first sign-in — that would be a takeover. */
  | "agent_cannot_sign_in";

export type SignInResult =
  | { ok: true; identity: IdentityRow; role: string; bootstrapped: boolean }
  /** `identity` only with `no_console_access`: who signed in, with no level in Admin. */
  | { ok: false; refusal: SignInRefusal; detail: string; identity?: IdentityRow };

/**
 * Steps 0–3 of a sign-in: **authenticate an identity, provision it if the
 * admission rules allow, and confirm it and its org are active** — and nothing
 * more. No bootstrap, no `management` grant. This is the part that is the same
 * whether the caller is the console (which then requires `management`) or the
 * suite's identity provider (`/api/authorize`, which then requires a live grant
 * for the *target* app, checked at issuance) — and whichever provider vouched.
 *
 * One function for both providers and both callers, so none of the four can
 * drift: the console's login policy and the IdP's are the *same* provisioning
 * decision with two different access checks bolted on afterwards, and a
 * Microsoft sign-in is admitted by exactly the rules a Google one is.
 */
export type ResolveResult =
  | { ok: true; identity: IdentityRow; org: OrgRow }
  | { ok: false; refusal: SignInRefusal; detail: string };

export async function resolveSsoIdentity(db: Db, sso: SsoIdentity): Promise<ResolveResult> {
  // One person per address: every comparison below is on this form, whichever
  // provider spelled it.
  const email = sso.email.trim().toLowerCase();
  const domain = domainOf(email);

  // Step 0. The door. Checked before anything can be created, because the step
  // below provisions — and without this, the console's public sign-in URL is an
  // identity-creation endpoint for every Google and Microsoft account there is.
  const admission = await mayAttemptSignIn(db, email);
  if (!admission.allowed) {
    return {
      ok: false,
      refusal: "domain_not_allowed",
      detail: `@${domain} is not admitted here, and ${email} holds no invitation or identity.`,
    };
  }

  // Step 1. The subject is the identity. An email match is never enough to
  // resolve one — an address can be reassigned by an IdP to a new hire, and
  // following it would hand that hire the previous holder's grants.
  let identity = await findBySsoSubject(db, sso.provider, sso.subject);

  if (!identity) {
    const created = await createIdentityForNewSubject(db, sso, email, domain);
    if (!created.ok) return created;
    identity = created.identity;
  } else {
    // Known subject. Refresh the display attributes and stamp the login; the
    // org is deliberately not re-derived from the address, because moving an
    // identity between organizations is a decision, not a consequence of
    // somebody's email changing.
    identity = await provisionFromSso(db, {
      email,
      name: sso.name,
      image: sso.picture,
      orgId: identity.orgId,
      provider: sso.provider,
      subject: sso.subject,
    });
  }

  // Unreachable while `linkSsoSubject` refuses agents (no agent holds a
  // subject to be found by), and kept so that stays true if it ever is not.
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

  // The provider vouched and this person is admitted: the proof that this server's Google or Microsoft sign-in
  // works, which the setup link's window waits for (`setup-link.ts`).
  await noteSignedIn(db, identity.id, sso.provider);

  return { ok: true, identity, org };
}

/**
 * Does the home org's own domain make this address console staff on first sight? Only for the home org, only for
 * its own domain, and never when that domain is a free-mail one (see the comment at the call).
 */
export function autoGrantsHomeStaff(org: Pick<OrgRow, "kind" | "domain">, domain: string): boolean {
  return org.kind === "home" && Boolean(org.domain) && domain === org.domain && !isFreeMailDomain(domain);
}

export async function signInWithSso(db: Db, sso: SsoIdentity): Promise<SignInResult> {
  const resolved = await resolveSsoIdentity(db, sso);
  if (!resolved.ok) return resolved;
  const { identity, org } = resolved;
  const email = identity.email;
  const domain = domainOf(email);

  // Step 4. The console has to be able to mint its own first admin, because
  // granting `management` requires `management`.
  const bootstrapped = await bootstrapIfFirstRun(db, identity);

  // Step 5. Holding an identity here is not console access — most people in
  // this database are Arctic or Fennec users who will never see this app.
  //
  // The one exception, and only while the console has no Owner at all: an
  // address on the home org's own domain becomes the Owner when it shows up
  // without a live grant, so a console whose bootstrap address was never used
  // can still get its first one. It used to make every such address an Owner,
  // every time; since an Owner manages every product (
  // `modules/grants/owner-rule.ts`) that would hand the whole suite to anybody
  // on the company's domain who opened this page. Once there is an Owner, the
  // rest are given the console by one, like any other access. Gated on
  // `identity.orgId === org.id` here
  // (both already loaded, both the home org) so this can never fire for a
  // client-org identity that happens to share the domain string — invariant 4
  // is enforced again inside `grantApp` regardless.
  //
  // Never on a free-mail domain: an install whose owner signed in with a Gmail
  // address recorded gmail.com as the home domain, and this would have made
  // every Gmail account an owner. There the only owner is the one
  // `bootstrapIfFirstRun` names, and everybody else needs an invitation.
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
    // The console's first Owner manages every connected product, as the bootstrap address would.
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

/**
 * Steps 2 and 3: there is no identity behind this provider account yet. Decide
 * whether one may be created, and in which org. `email` is already normalized.
 */
async function createIdentityForNewSubject(
  db: Db,
  sso: SsoIdentity,
  email: string,
  domain: string,
): Promise<{ ok: true; identity: IdentityRow } | { ok: false; refusal: SignInRefusal; detail: string }> {
  // An address already in use by another subject is refused outright. This is
  // the single most important refusal in the file: linking on an email match
  // turns any email-verification weakness anywhere upstream into full account
  // takeover of a console admin.
  //
  // **Unless the identity has no provider link at all.** An identity created by
  // an administrator or by the importer has nothing to take over — there is no
  // other account it could be confused with, and the address on it was chosen
  // deliberately by somebody who already had console access. Binding the first
  // provider account whose *verified* address matches is the same proof of
  // mailbox control the email sign-in path already accepts for these identities,
  // so refusing here would not be stricter, only more broken: it locked out
  // every imported administrator, which is exactly what it did in production.
  //
  // The narrowness is the safety. An identity that already has any provider link
  // — Google or Microsoft — is still refused, so this can never move a binding
  // or add a second provider to a person by address alone; only create the
  // first one.
  const existing = await findByEmail(db, email);
  if (existing) {
    // An agent has no link, but it is not unclaimed: it is a principal an
    // administrator created to never sign in. Its address is a name, not a
    // mailbox anybody's verified account should be able to step into.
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

  // Step 2 — an invitation names both the person and the org, so it is the
  // strongest signal available and it is checked before any domain rule.
  const pending = await findPendingInvitationByEmail(db, email);
  if (pending) {
    const identity = await provisionFromSso(db, {
      email,
      name: sso.name || pending.name,
      image: sso.picture,
      orgId: pending.orgId,
      provider: sso.provider,
      subject: sso.subject,
    });

    // Shared with the email path, so a guest who arrives by link gets exactly
    // what a guest who arrives by Google or Microsoft gets. See `applyInvitation`.
    await applyInvitation(db, pending.id, identity.id, email);

    return { ok: true, identity };
  }

  // Step 3 — domain-derived provisioning.
  //
  // `ensureHomeOrg` runs first so the very first sign-in on an empty database
  // has a home org to land in, and it is seeded with the *bootstrap admin's*
  // domain. That is not a convenience: created with no domain, the home org
  // would match no address, so the first administrator would be refused with
  // "needs an invitation" and there would be nobody able to issue one.
  const bootstrapEmail = env().BOOTSTRAP_ADMIN_EMAIL;
  await ensureHomeOrg(db, bootstrapEmail ? domainOf(bootstrapEmail) : null);

  const org = await orgForDomain(db, domain);

  if (!org) {
    return {
      ok: false,
      refusal: "needs_invitation",
      detail:
        `@${domain} maps to no organization. A freemail address, or a domain nobody has ` +
        "claimed yet: either way this person needs an invitation.",
    };
  }

  // Invariant 6. A domain mapping says "addresses here belong to this org *if*
  // they get in". Whether a new address may get in at all is `auto_provision`,
  // and it is false by default so that mapping a domain does not admit every
  // account on it. The one address admitted by name is the bootstrap one, while
  // nobody holds access to Admin yet: a new install's home org starts with
  // joining by domain off, and its first Owner must still be able to arrive
  // by Google or Microsoft.
  if (!admitsNewAccount(org, await bootstrapAddressIsStillOpen(db, email))) {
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
  // The bell: a person who got in with no invitation. Home staff are told about once, as the owner they are made
  // a step later (`noteAutoOwner`), not twice.
  if (!autoGrantsHomeStaff(org, domain)) await noteJoinedByDomain(db, identity);
  return { ok: true, identity };
}

/**
 * May a provider account nobody has seen before, on this org's domain, be given an identity with no invitation?
 * Yes where the org lets anyone on its domain join; and, in the home org alone, for the bootstrap address while it
 * is still open (`bootstrapOpen`: {@link bootstrapAddressIsStillOpen}).
 */
export function admitsNewAccount(org: Pick<OrgRow, "kind" | "autoProvision">, bootstrapOpen: boolean): boolean {
  return org.autoProvision || (org.kind === "home" && bootstrapOpen);
}

/**
 * The bootstrap administrator, and nobody else, may be created with no invitation and no domain rule.
 *
 * Both conditions of `bootstrapIfFirstRun` that can be checked *before* an
 * identity exists are checked here, and the third (home org) is a consequence
 * of creating the row in the home org. On a console that already has an
 * administrator this returns false forever, so the exception closes itself.
 */
export async function bootstrapAddressIsStillOpen(db: Db, email: string): Promise<boolean> {
  const configured = env().BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
  if (!configured || configured !== email) return false;

  const [existing] = await db
    .select({ total: count() })
    .from(appGrants)
    .where(and(eq(appGrants.app, "management"), isNull(appGrants.revokedAt)));
  return (existing?.total ?? 0) === 0;
}

/**
 * Grant `management` to the very first admin, once, on an otherwise empty
 * console.
 *
 * **All three conditions are required, and each one alone is insufficient:**
 *
 *  - `BOOTSTRAP_ADMIN_EMAIL` matches this address exactly. Without it, the
 *    first person through the door becomes an administrator, which on a
 *    domain-provisioning deployment is whoever logs in first.
 *  - No live `management` grant exists anywhere. This is what makes it
 *    once-only: after the first admin exists, the variable is inert, so leaving
 *    it set in a `.env` is untidy rather than dangerous.
 *  - The identity is in the home org. `management` is a home-org-only app
 *    (invariant 4) and `grantApp` would refuse anyway — checked here so the
 *    refusal is a skipped bootstrap rather than a thrown error on a login path.
 */
export async function bootstrapIfFirstRun(db: Db, identity: IdentityRow): Promise<boolean> {
  const configured = env().BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
  if (!configured || configured !== identity.email) return false;
  if (identity.orgId !== env().HOME_ORG_ID) return false;

  const [existing] = await db
    .select({ total: count() })
    .from(appGrants)
    .where(and(eq(appGrants.app, "management"), isNull(appGrants.revokedAt)));
  if ((existing?.total ?? 0) > 0) return false;

  await grantApp(db, {
    identityId: identity.id,
    app: "management",
    role: "owner",
    actorIdentityId: null,
  });

  // The same person, into every product this deployment registers. On a box
  // `foxden init` paired, those products delegate sign-in here, and an issuer
  // with no grants refuses everyone — so without this the installer's own
  // address could open the console and nothing it administers. `admin` is the
  // product's own word in each of their vocabularies, never a mapping of
  // `owner`. Once-only for the same reason as the grant above.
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

/**
 * Human-readable copy for each refusal, for the sign-in page.
 *
 * Kept next to the refusal codes rather than in the page component so adding a
 * code without its message is a type error. The messages say what the person
 * should *do*; "access denied" sends everyone to the same support channel
 * regardless of which of six unrelated things went wrong.
 */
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
    title: "This console is for Owners",
    body: "Your account is recognised, but Foxden Admin's console is for Owners and the people an Owner lets view it. Open one of your apps instead: it signs you in with the same account.",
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

/** The one refusal for an agent's address, on every sign-in path. */
export function agentRefusal(email: string): { ok: false; refusal: SignInRefusal; detail: string } {
  return {
    ok: false,
    refusal: "agent_cannot_sign_in",
    detail: `${email} is an agent identity; an agent never signs in and is never claimed by a sign-in.`,
  };
}

/** How many provider links an identity has. Zero means nothing can be taken
 *  over by binding one — see the note in `createIdentityForNewSubject`. */
async function countSsoLinks(db: DbOrTx, identityId: string): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(ssoLinks)
    .where(eq(ssoLinks.identityId, identityId));
  return row?.total ?? 0;
}
