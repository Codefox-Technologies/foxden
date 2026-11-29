import { and, eq, isNull } from "drizzle-orm";
import { domainOf, isFreeMailDomain } from "@codefox/shared/tenancy/domains.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { env } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { invitations, orgs } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import { grantApp, ownerManagesProducts } from "@/modules/grants/service";
import { findByEmail } from "@/modules/identities/service";
import { acceptInvitation } from "@/modules/invitations/service";
import { noteInvitationAccepted } from "@/modules/notifications/writers";

/**
 * Who may knock on this console's door at all — shared by both sign-in paths.
 *
 * **Holding a Codefox account was never console access**; a live `management`
 * grant is, and that is checked at the end of every sign-in and again on every
 * request. This module is the check at the *other* end: who is allowed to reach
 * a sign-in attempt in the first place, before anything is created.
 *
 * The distinction matters because the door has a side effect. `signInWithSso`
 * provisions an identity for an address whose domain maps to an auto-provisioning
 * org, and a home org may be one (an Owner turns that on; every home org made
 * earlier has it on). Without a gate here, the
 * console's public sign-in URL is an identity-creation endpoint for anyone
 * Google or Microsoft will authenticate. They would be refused `no_console_access` a moment
 * later, but the row would already exist, in the org that administers the suite.
 */

export type Admission =
  | { allowed: true; reason: "domain" | "invitation" | "existing_identity" }
  | { allowed: false };

/**
 * The domains this console admits without an invitation.
 *
 * `SIGNIN_ALLOWED_DOMAINS` when set, otherwise the home organization's own
 * domain — which is the honest default, since `management` is a home-org-only
 * grant and nobody outside it can hold console access anyway.
 *
 * **An empty result is invitation-only, not open.** A deployment whose home org
 * has no domain recorded admits nobody by domain rather than admitting
 * everybody; the failure mode of a missing value should be "I can't get in",
 * which is loud and safe, not "everyone can", which is quiet and not.
 */
export async function allowedDomains(db: DbOrTx): Promise<string[]> {
  const configured = env().SIGNIN_ALLOWED_DOMAINS;
  if (configured) {
    return configured
      .split(",")
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean);
  }

  const rows = await db
    .select({ domain: orgs.domain })
    .from(orgs)
    .where(eq(orgs.id, env().HOME_ORG_ID))
    .limit(1);

  const domain = rows[0]?.domain;
  // A free-mail home domain (a box recorded before boot refused it) admits nobody by domain.
  return domain && !isFreeMailDomain(domain) ? [domain.toLowerCase()] : [];
}

/**
 * May this address attempt a sign-in here?
 *
 * Three ways in, in the order they are cheapest to check:
 *
 *  1. **Domain.** Codefox staff, by the rule above.
 *  2. **A pending invitation.** This is why the gate is not a bare domain
 *     check: an invited guest from a client org has to be able to reach the
 *     console once to accept, and their domain is by definition not ours.
 *  3. **An identity that already exists.** Someone an administrator deliberately
 *     created or imported. Refusing them would make the gate retroactive, and
 *     an imported admin would be locked out by a config change nobody
 *     connected to them.
 *
 * Side-effect free: it is reached from unauthenticated endpoints, including the
 * one that decides whether to send mail.
 */
export async function mayAttemptSignIn(db: Db, rawEmail: string): Promise<Admission> {
  const email = rawEmail.trim().toLowerCase();
  if (!email) return { allowed: false };

  const domains = await allowedDomains(db);
  if (domains.includes(domainOf(email))) return { allowed: true, reason: "domain" };

  if (await findPendingInvitationByEmail(db, email)) {
    return { allowed: true, reason: "invitation" };
  }

  if (await findByEmail(db, email)) return { allowed: true, reason: "existing_identity" };

  return { allowed: false };
}

/**
 * The pending invitation for an address, or `null`.
 *
 * Expiry is checked here rather than in SQL so an expired invitation reads as
 * "no invitation" and falls through to the domain rules, instead of blocking a
 * sign-in that domain provisioning would otherwise have allowed.
 */
export async function findPendingInvitationByEmail(
  db: DbOrTx,
  email: string,
): Promise<{ id: string; orgId: string; name: string | null } | null> {
  const rows = await db
    .select({ id: invitations.id, orgId: invitations.orgId, name: invitations.name, expiresAt: invitations.expiresAt })
    .from(invitations)
    .where(
      and(
        eq(invitations.email, email.trim().toLowerCase()),
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
      ),
    )
    .orderBy(invitations.createdAt)
    .limit(1);

  const row = rows[0];
  if (!row) return null;
  if (row.expiresAt.getTime() <= Date.now()) return null;
  return { id: row.id, orgId: row.orgId, name: row.name };
}

/**
 * Mark an invitation accepted and apply the grants it promised.
 *
 * Shared by both sign-in paths so a guest who arrives by email link gets
 * exactly what a guest who arrives by Google or Microsoft gets. The grants go through the
 * same `grantApp` the console uses, so invariant 4 and the role vocabulary are
 * enforced here too rather than only in the UI.
 *
 * An entry that no longer validates — the org changed kind since the invitation
 * was written — is **skipped rather than failing the sign-in**. The person is
 * legitimately here; they simply get less than a stale invitation promised, and
 * the audit row records which entry was dropped and why.
 */
export async function applyInvitation(
  db: Db,
  invitationId: string,
  identityId: string,
  email: string,
): Promise<void> {
  const apps = await acceptInvitation(db, invitationId, identityId, email);

  for (const entry of apps) {
    try {
      await grantApp(db, {
        identityId,
        app: entry.app as AppId,
        role: entry.role,
        actorIdentityId: null,
      });
    } catch (error) {
      await writeAudit(db, {
        actorIdentityId: null,
        action: "invitation.grant_skipped",
        entityType: "invitation",
        entityId: invitationId,
        after: {
          app: entry.app,
          role: entry.role,
          reason: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }
  // An invitation that made an Owner gives them every connected product too (`modules/grants/owner-rule.ts`), so it
  // holds even when their first sign-in is to a product and not to this console.
  await ownerManagesProducts(db, { identityId, actorIdentityId: null });

  // The console's bell: the people who issue invitations hear that one was taken up (never fails the sign-in).
  const person = await findByEmail(db, email).catch(() => null);
  await noteInvitationAccepted(db, { id: identityId, email, name: person?.name ?? null });
}
