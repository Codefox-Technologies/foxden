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
import { noteSignedIn } from "./sign-in-record";

/**
 * Email sign-in — the console's second door, and its lockout recovery.
 *
 * **Why it exists.** Each identity provider is a single piece of configuration
 * living in someone else's cloud (a Google OAuth client, an Entra app
 * registration), and one wrong redirect URI there can lock every administrator
 * out — including the one who would go and fix it.
 * A door that depends on a *different* system than the one that failed is the
 * difference between an outage and an unrecoverable one.
 *
 * **How it stays as strong as the provider paths.** The invariant that governs
 * `signInWithSso` is "the subject is the identity; an email match is never
 * enough". Nothing here weakens it, because this path never *links* anything:
 *
 *   - It resolves an identity **that already exists**, and otherwise refuses.
 *     Two exceptions, both of which name the address in advance rather than
 *     inferring it: an open invitation (the invitation itself already assumes
 *     that whoever receives mail there is the intended person — that is what
 *     makes emailing the link a sane way to deliver it), and the bootstrap
 *     administrator on an empty console, guarded by the same three conditions
 *     as `bootstrapIfFirstRun`.
 *   - It **never writes an `sso_links` row**, so a mailbox can never become the
 *     provider account behind an identity. An address that already belongs to a
 *     provider-linked identity signs in as that identity — which is correct, the
 *     mailbox was just proven — but gains no new binding.
 *   - It **never provisions from a domain rule**. `auto_provision` admits new
 *     provider accounts on a claimed domain; extending that to "anyone who can
 *     receive mail at the domain" would make an open mail relay an admission
 *     policy.
 *
 * The credential is a 256-bit token that exists in exactly two places: the
 * recipient's inbox, and — as an HMAC under this service's `email_login` key —
 * one database row. It is single-use and short-lived, and redemption burns it
 * with a conditional UPDATE so two fetches of the same link cannot both win.
 */

export type EmailSignInResult =
  | { ok: true; identity: IdentityRow; role: string | null; bootstrapped: boolean }
  | Extract<SignInResult, { ok: false }>;

/** Ten minutes. A link is a live credential; it should not outlive the walk to
 *  another device by much, and it costs one click to get a new one. */
const TOKEN_TTL_MS = 10 * 60 * 1000;

/** One link per address per minute. Stops a form from being a mail cannon
 *  pointed at somebody else's inbox, at no cost to a real user who mistyped. */
const ISSUE_COOLDOWN_MS = 60 * 1000;

/** At most three live links per address. A person retrying is fine; an
 *  unbounded set of simultaneously-valid credentials for one mailbox is not. */
const MAX_LIVE_TOKENS = 3;

export type IssueOutcome =
  /** A link was mailed. */
  | { status: "sent" }
  /** Deliberately silent: the address cannot sign in, or is rate-limited. The
   *  caller must render the SAME copy as `sent` — see the note below. */
  | { status: "suppressed"; reason: string }
  /** Delivery itself failed. The caller says so, because an operator can act on
   *  it and a user who is told "check your inbox" cannot. */
  | { status: "send_failed"; detail: string };

/**
 * Issue and mail a sign-in link, or quietly decline to.
 *
 * **`suppressed` and `sent` must be indistinguishable to the browser.** This
 * endpoint is unauthenticated, so a response that differed between "no such
 * administrator" and "link sent" would turn the login form into an oracle that
 * enumerates who administers the Codefox suite — a target list. The reason is
 * returned so it can go to the server log, never to the page.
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

  // The token is a query parameter because it has to survive a mail client's
  // link rewriting, which a fragment does not. That puts it in this service's
  // access log for ten minutes — acceptable only because it is single-use and
  // burned on first redemption, which is the property the log exposure is
  // traded against.
  const destination = safeReturnPath(next);
  const url = `${origin}/api/auth/email/callback?token=${encodeURIComponent(token)}` +
    (destination ? `&next=${encodeURIComponent(destination)}` : "");
  const sent = await deliver(email, url);
  if (!sent.ok) {
    // Burn the row rather than leave a valid credential behind a mail that was
    // never delivered.
    await db
      .delete(emailLoginTokens)
      .where(eq(emailLoginTokens.tokenHash, hashToken(token, "email_login")));
    return { status: "send_failed", detail: sent.detail ?? "unknown delivery failure" };
  }

  return { status: "sent" };
}

/**
 * Redeem a link and decide the sign-in, or refuse.
 *
 * The burn happens **first** and is atomic. A token checked before it is
 * consumed is a token two concurrent requests can both pass — and the second
 * one is, by definition, not the person who received the mail.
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
    // One refusal for "never existed", "already used" and "expired" on purpose.
    // Distinguishing them tells an unauthenticated caller whether a token they
    // guessed ever existed, and all three have the same next action anyway.
    return {
      ok: false,
      refusal: "email_link_invalid",
      detail: "token is unknown, already used, or expired.",
    };
  }

  const result = await signInWithEmail(db, row.email, identityOnly);
  // A mailed link that was used: the proof that this server's mail sender works, which the setup link's window
  // waits for. Recorded here and not in `signInWithEmail`, which the setup link runs too.
  if (result.ok) await noteSignedIn(db, result.identity.id, "email");
  return result;
}

/**
 * Everything between "this mailbox was proven" and "there is a session".
 *
 * Mirrors `signInWithSso`'s steps 4 and 5 exactly, and deliberately has no
 * equivalent of its steps 2 and 3 — see the header note on why invitations and
 * domain auto-provisioning do not apply to a mailbox proof.
 */
export async function signInWithEmail(db: Db, rawEmail: string, identityOnly = false): Promise<EmailSignInResult> {
  const email = rawEmail.trim().toLowerCase();

  // The same door as the provider paths. A redeemed link proves the mailbox, not
  // that the mailbox is welcome here.
  const admission = await mayAttemptSignIn(db, email);
  if (!admission.allowed) {
    return {
      ok: false,
      refusal: "domain_not_allowed",
      detail: `${email} is not admitted to this console.`,
    };
  }

  let identity = await findByEmail(db, email);

  // A proven mailbox at an agent's address is still not the agent: an agent
  // never signs in, and its address was chosen to receive no mail at all.
  if (identity?.kind === "agent") return agentRefusal(email);

  if (!identity) {
    // An invited guest, arriving by link because no provider is available to them
    // or to this deployment. Provisioning from an invitation is safe on this
    // path for the reason the invitation itself relies on: it names an address,
    // and the person just proved they receive mail at it.
    const pending = await findPendingInvitationByEmail(db, email);
    if (pending) {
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
 * Whether an address is worth mailing a link to.
 *
 * Side-effect free by design: it is called from an unauthenticated endpoint, so
 * it must not create anything. The provisioning half happens only after a link
 * has actually been redeemed.
 */
async function canReceiveSignInLink(db: Db, email: string): Promise<boolean> {
  if (!(await mayAttemptSignIn(db, email)).allowed) return false;
  const existing = await findByEmail(db, email);
  // No link is ever mailed to an agent's address: it can never be redeemed.
  if (existing) return existing.kind !== "agent";
  if (await findPendingInvitationByEmail(db, email)) return true;
  return bootstrapAddressIsStillOpen(db, email);
}

/**
 * Create the first administrator's identity, with **no SSO link**.
 *
 * The absent `sso_links` row is the point — see `provisionWithoutSso`.
 */
async function provisionBootstrapAdmin(db: Db, email: string): Promise<IdentityRow | null> {
  if (!(await bootstrapAddressIsStillOpen(db, email))) return null;

  const home = await ensureHomeOrg(db, domainOf(email));
  return provisionWithoutSso(db, email, home.id, "BOOTSTRAP_ADMIN_EMAIL");
}

/**
 * Create an identity with **no `sso_links` row**, and say in the audit why.
 *
 * The absent link is the point on both paths that reach here. It leaves
 * `findBySsoSubject` with nothing to match, so the first Google or Microsoft
 * sign-in for this address takes the deliberate claim branch in `createIdentityForNewSubject`
 * — narrow, audited, and impossible on an identity that is already bound —
 * rather than a silent link on an email match.
 */
async function provisionWithoutSso(
  db: Db,
  email: string,
  orgId: string,
  via: string,
  // The name the inviter typed: a mailbox proves an address, not a name, and
  // without it every product showed this person as their address's local part.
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

/** Housekeeping. Cheap, and safe to call from the issuance path. */
export async function pruneExpiredSignInLinks(db: Db): Promise<void> {
  await db.delete(emailLoginTokens).where(sql`${emailLoginTokens.expiresAt} < now()`);
}

/** Re-exported so the routes import one module. */
export type { SignInRefusal };
