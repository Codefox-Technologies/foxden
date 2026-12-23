import { and, count, eq, isNull } from "drizzle-orm";
import { domainOf, isFreeMailDomain } from "@codefox/shared/tenancy/domains.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { env } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { appGrants, invitations, orgs } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import { grantApp, ownerManagesProducts } from "@/modules/grants/service";
import { findByEmail } from "@/modules/identities/service";
import { acceptInvitation } from "@/modules/invitations/service";
import { noteInvitationAccepted } from "@/modules/notifications/writers";

/**
 * Who may attempt a sign-in at all, checked before anything is created. Console access itself is a live
 * `management` grant, checked at the end of every sign-in and on every request.
 * Without this gate the public sign-in URL would create an identity, in an auto-provisioning home org, for
 * anyone Google or Microsoft will authenticate.
 */

export type Admission =
  | { allowed: true; reason: "domain" | "invitation" | "existing_identity" | "bootstrap" }
  | { allowed: false };

/**
 * `SIGNIN_ALLOWED_DOMAINS` when set, otherwise the home organization's own domain. **An empty result is
 * invitation-only, not open**: a missing value must fail loud and safe.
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
  // A free-mail home domain admits nobody by domain.
  return domain && !isFreeMailDomain(domain) ? [domain.toLowerCase()] : [];
}

/**
 * 1. **Domain**, by the rule above.
 * 2. **A pending invitation**: an invited guest's domain is by definition not ours.
 * 3. **An identity that already exists**, or a config change would lock out somebody an administrator created.
 * 4. **The bootstrap address, while nobody holds access to Admin** ({@link bootstrapAddressIsStillOpen}), or a
 * new install's first owner could never get in.
 * Free of side effects: it is reached from unauthenticated endpoints, including the one that decides whether
 * to send mail.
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

  if (await bootstrapAddressIsStillOpen(db, email)) return { allowed: true, reason: "bootstrap" };

  return { allowed: false };
}

/**
 * The only address created with no invitation and no domain rule. False for ever once the console has an
 * administrator, so the exception closes itself.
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
 * Expiry is checked here, not in SQL, so an expired invitation reads as none and falls through to the domain
 * rules.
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
 * Shared by both sign-in paths. The grants go through `grantApp`, so every rule holds here too. An entry that
 * no longer validates is **skipped and never fails the sign-in**; the audit row records which was dropped and
 * why.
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
  // Here, so it holds even when a new Owner's first sign-in is to a product and not to this console.
  await ownerManagesProducts(db, { identityId, actorIdentityId: null });

  // Never fails the sign-in.
  const person = await findByEmail(db, email).catch(() => null);
  await noteInvitationAccepted(db, { id: identityId, email, name: person?.name ?? null });
}
