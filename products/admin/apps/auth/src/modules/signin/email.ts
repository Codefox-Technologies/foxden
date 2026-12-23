import { and, count, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { domainOf } from "@codefox/shared/tenancy/domains.ts";
import { generateToken, hashToken } from "@/common/crypto";
import { newId } from "@/common/ids";
import type { Db } from "@/db/client";
import { emailLoginTokens, identities } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import { hasLiveGrant } from "@/modules/grants/service";
import { findByEmail, type IdentityRow } from "@/modules/identities/service";
import { ensureHomeOrg, getOrg } from "@/modules/orgs/service";
import { applyInvitation, findPendingInvitationByEmail, mayAttemptSignIn } from "./policy";
import { agentRefusal, bootstrapAddressIsStillOpen, bootstrapIfFirstRun, type SignInRefusal, type SignInResult } from "./service";
import { ASK_COOLDOWN_MS, LINK_TTL_MS, MAX_LIVE_LINKS } from "./asked";
import { noteSignedIn } from "./sign-in-record";

/**
 * The way in when a provider's configuration has locked out every administrator. It is as strong as the
 * provider paths because it never *links* anything:
 * - It resolves an identity **that already exists**, or refuses. Two exceptions name the address in advance:
 * an open invitation, and the bootstrap administrator on an empty console.
 * - It **never writes an `sso_links` row**, so a mailbox never becomes the provider account behind an
 * identity.
 * - It **never provisions from a domain rule**: receiving mail at a domain is not an admission policy.
 * The token exists only in the inbox and as an HMAC in one row. It is single-use, burned by a conditional
 * UPDATE so two fetches of one link cannot both win.
 */

export type EmailSignInResult =
  | { ok: true; identity: IdentityRow; role: string | null; bootstrapped: boolean }
  | Extract<SignInResult, { ok: false }>;

/** A link is a live credential, and a new one costs one click. */
const TOKEN_TTL_MS = LINK_TTL_MS;

/** Stops the form from being a mail cannon pointed at somebody else's inbox. */
const ISSUE_COOLDOWN_MS = ASK_COOLDOWN_MS;

/** An unbounded set of live credentials for one mailbox is not fine. */
const MAX_LIVE_TOKENS = MAX_LIVE_LINKS;

type IssueOutcome =
  | { status: "sent" }
  /** The address cannot sign in, or is rate-limited. The caller must render the SAME copy as `sent`. */
  | { status: "suppressed"; reason: string }
  /** For the server log only: said to the browser, it would tell that the address can sign in. */
  | { status: "send_failed"; detail: string };

/**
 * **`suppressed` and `sent` must be indistinguishable to the browser**: a difference would tell anyone who
 * administers the suite. The reason goes to the server log, never to the page. The limits are silent for the
 * same reason; what a person is told comes from `./asked.ts`.
 */
export async function issueSignInLink(
  db: Db,
  rawEmail: string,
  meta: { ip?: string | null; userAgent?: string | null } = {},
  deliver: (to: string, url: string) => Promise<{ ok: boolean; detail?: string }>,
  origin: string,
  next?: string | null,
): Promise<IssueOutcome> {
  const email = rawEmail.trim().toLowerCase();

  if (!(await canReceiveSignInLink(db, email))) {
    return { status: "suppressed", reason: "address cannot sign in to this console" };
  }

  const recent = await db
    .select({ createdAt: emailLoginTokens.createdAt })
    .from(emailLoginTokens)
    .where(eq(emailLoginTokens.email, email))
    .orderBy(desc(emailLoginTokens.createdAt))
    .limit(1);
  const last = recent[0]?.createdAt;
  if (last && Date.now() - last.getTime() < ISSUE_COOLDOWN_MS) {
    return { status: "suppressed", reason: "rate limited (cooldown)" };
  }

  const [live] = await db
    .select({ total: count() })
    .from(emailLoginTokens)
    .where(
      and(
        eq(emailLoginTokens.email, email),
        isNull(emailLoginTokens.consumedAt),
        gt(emailLoginTokens.expiresAt, new Date()),
      ),
    );
  if ((live?.total ?? 0) >= MAX_LIVE_TOKENS) {
    return { status: "suppressed", reason: "rate limited (too many live links)" };
  }

  const token = generateToken();
  await db.insert(emailLoginTokens).values({
    id: newId("eml"),
    email,
    tokenHash: hashToken(token, "email_login"),
    expiresAt: new Date(Date.now() + TOKEN_TTL_MS),
    requestedIp: meta.ip ?? null,
    requestedUserAgent: meta.userAgent ?? null,
  });

  // A query parameter, because a mail client's link rewriting drops a fragment. It lands in the access log,
  // which is acceptable only because it is burned on first redemption.
  const destination = safeReturnPath(next);
  const url = `${origin}/api/auth/email/callback?token=${encodeURIComponent(token)}` +
    (destination ? `&next=${encodeURIComponent(destination)}` : "");
  const sent = await deliver(email, url);
  if (!sent.ok) {
    // Never leave a valid credential behind a mail that was not delivered.
    await db
      .delete(emailLoginTokens)
      .where(eq(emailLoginTokens.tokenHash, hashToken(token, "email_login")));
    return { status: "send_failed", detail: sent.detail ?? "unknown delivery failure" };
  }

  return { status: "sent" };
}

/**
 * The burn happens **first** and is atomic: checked before it is consumed, a token could pass two concurrent
 * requests.
 */
export async function consumeSignInLink(db: Db, token: string, identityOnly = false): Promise<EmailSignInResult> {
  if (!token) {
    return { ok: false, refusal: "email_link_invalid", detail: "no token supplied." };
  }

  const burned = await db
    .update(emailLoginTokens)
    .set({ consumedAt: sql`now()` })
    .where(
      and(
        eq(emailLoginTokens.tokenHash, hashToken(token, "email_login")),
        isNull(emailLoginTokens.consumedAt),
        gt(emailLoginTokens.expiresAt, new Date()),
      ),
    )
    .returning({ email: emailLoginTokens.email });

  const row = burned[0];
  if (!row) {
    // One refusal for "never existed", "already used" and "expired" on purpose, so a guessed token learns nothing.
    return {
      ok: false,
      refusal: "email_link_invalid",
      detail: "token is unknown, already used, or expired.",
    };
  }

  const result = await signInWithEmail(db, row.email, identityOnly);
  // The proof that this server's mail sender works, which the setup link's window waits for. Not in
  // `signInWithEmail`, which the setup link runs too.
  if (result.ok) await noteSignedIn(db, result.identity.id, "email");
  return result;
}

/** Mirrors `signInWithSso`'s steps 4 and 5, and deliberately not its steps 2 and 3 (see the header). */
export async function signInWithEmail(db: Db, rawEmail: string, identityOnly = false): Promise<EmailSignInResult> {
  const email = rawEmail.trim().toLowerCase();

  // A redeemed link proves the mailbox, not that the mailbox is welcome here.
  const admission = await mayAttemptSignIn(db, email);
  if (!admission.allowed) {
    return {
      ok: false,
      refusal: "domain_not_allowed",
      detail: `${email} is not admitted to this console.`,
    };
  }

  let identity = await findByEmail(db, email);

  // A proven mailbox at an agent's address is still not the agent: an agent never signs in.
  if (identity?.kind === "agent") return agentRefusal(email);

  if (!identity) {
    // Safe on this path: the invitation names an address, and the person just proved they receive mail at it.
    const pending = await findPendingInvitationByEmail(db, email);
    if (pending) {
      // Before anything is written: an invitation to an org suspended since stays open, with no identity and no
      // grants.
      const invitingOrg = await getOrg(db, pending.orgId);
      if (!invitingOrg || invitingOrg.status !== "active") {
        return {
          ok: false,
          refusal: "org_not_active",
          detail: `organization ${pending.orgId} is ${invitingOrg?.status ?? "missing"}.`,
        };
      }
      identity = await provisionWithoutSso(db, email, pending.orgId, "invitation", pending.name);
      await applyInvitation(db, pending.id, identity.id, email);
    }
  }

  if (!identity) {
    const bootstrap = await provisionBootstrapAdmin(db, email);
    if (!bootstrap) {
      return {
        ok: false,
        refusal: "email_signin_no_identity",
        detail: `${email} has no identity here, holds no invitation, and is not the bootstrap address.`,
      };
    }
    identity = bootstrap;
  }

  if (identity.status !== "active") {
    return { ok: false, refusal: "identity_suspended", detail: "this identity is suspended." };
  }

  const org = await getOrg(db, identity.orgId);
  if (!org || org.status !== "active") {
    return {
      ok: false,
      refusal: "org_not_active",
      detail: `organization ${identity.orgId} is ${org?.status ?? "missing"}.`,
    };
  }

  const bootstrapped = await bootstrapIfFirstRun(db, identity);

  const grant = await hasLiveGrant(db, identity.id, "management");
  if (!grant && !identityOnly) {
    return {
      ok: false,
      refusal: "no_console_access",
      detail: `${email} has no management grant.`,
      identity,
    };
  }

  await db
    .update(identities)
    .set({ lastLoginAt: sql`now()` })
    .where(eq(identities.id, identity.id));

  return { ok: true, identity, role: grant?.role ?? null, bootstrapped };
}

/**
 * Free of side effects: it is called from an unauthenticated endpoint. Provisioning happens only after a link
 * has been redeemed.
 */
async function canReceiveSignInLink(db: Db, email: string): Promise<boolean> {
  if (!(await mayAttemptSignIn(db, email)).allowed) return false;
  const existing = await findByEmail(db, email);
  // No link is ever mailed to an agent's address: it can never be redeemed.
  if (existing) return existing.kind !== "agent";
  if (await findPendingInvitationByEmail(db, email)) return true;
  return bootstrapAddressIsStillOpen(db, email);
}

/** With **no SSO link**, on purpose: see `provisionWithoutSso`. */
async function provisionBootstrapAdmin(db: Db, email: string): Promise<IdentityRow | null> {
  if (!(await bootstrapAddressIsStillOpen(db, email))) return null;

  const home = await ensureHomeOrg(db, domainOf(email));
  return provisionWithoutSso(db, email, home.id, "BOOTSTRAP_ADMIN_EMAIL");
}

/**
 * The absent `sso_links` row is the point: the first Google or Microsoft sign-in for this address then takes
 * the deliberate, audited claim branch in `createIdentityForNewSubject`, never a silent link on an email
 * match.
 */
async function provisionWithoutSso(
  db: Db,
  email: string,
  orgId: string,
  via: string,
  // The name the inviter typed: a mailbox proves an address, not a name.
  name: string | null = null,
): Promise<IdentityRow> {
  const created = await db
    .insert(identities)
    .values({ id: newId("idn"), email, orgId, name, lastLoginAt: sql`now()` })
    .returning();

  const identity = created[0] as IdentityRow;

  await writeAudit(db, {
    actorIdentityId: null,
    action: "identity.provisioned",
    entityType: "identity",
    entityId: identity.id,
    after: { email, orgId, provider: "email", via },
  });

  return identity;
}

export async function pruneExpiredSignInLinks(db: Db): Promise<void> {
  await db.delete(emailLoginTokens).where(sql`${emailLoginTokens.expiresAt} < now()`);
}

export type { SignInRefusal };
