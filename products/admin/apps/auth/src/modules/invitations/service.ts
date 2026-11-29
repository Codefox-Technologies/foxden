import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { isGrantable, isRoleValid } from "@codefox/shared/auth/grants.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { LINK_TTL_MS } from "@codefox/shared/auth/link-token.ts";
import { generateToken, hashToken } from "@/common/crypto";
import { newId } from "@/common/ids";
import { env } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { identities, invitations, orgs } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import { configuredApps } from "@/lib/configured-apps";

/**
 * Invitations — the membership list a domain mapping is not.
 *
 * **Delivery is out-of-band, by design (invariant 5).** Creating an invitation
 * returns a URL. There is no Resend key here, no SMTP, no queue, and adding one
 * is not the missing piece: an admin sends the link however they already talk
 * to that person. A mail dependency would be a new outage surface on the path
 * that onboards people, in exchange for saving one paste.
 *
 * The token is random, shown once, and never stored — the row holds
 * `hashToken(token, 'invite')` under this service's `codefox-auth:` prefix.
 * Never Fennec's `codefox-crm:`: if the two services ever share an `APP_SECRET`
 * value, the distinct prefixes are the only thing stopping a Fennec invite
 * token from hashing to a valid row here.
 */

export class InvitationRefused extends Error {
  constructor(
    readonly code:
      | "org_not_found"
      | "app_not_configured"
      | "org_not_active"
      | "app_not_grantable_to_org"
      | "role_not_in_app_vocabulary"
      | "invitation_not_found"
      | "invitation_expired"
      | "invitation_used"
      | "invitation_revoked"
      | "email_mismatch"
      | "already_has_account",
    message: string,
  ) {
    super(message);
    this.name = "InvitationRefused";
  }
}

export interface CreateInvitationInput {
  email: string;
  orgId: string;
  name?: string | null;
  /** Applied on accept. Roles in each target app's own vocabulary, verbatim. */
  apps: Array<{ app: AppId; role: string }>;
  actorIdentityId: string | null;
}

export interface CreatedInvitation {
  id: string;
  email: string;
  orgId: string;
  expiresAt: Date;
  /** The full URL to hand to the invitee. Shown once and never recoverable —
   *  only its hash is stored, so a lost link is re-issued, not looked up. */
  url: string;
  /** Earlier invitations to the same address that were still open: this one replaces them, and their links no
   *  longer work. Empty for a first invitation. */
  replaced: Array<{ id: string; createdAt: Date }>;
}

/**
 * Create an invitation, validating the apps it promises **now** rather than at
 * accept time.
 *
 * Checking at creation is what makes the promise honest: an invitation offering
 * a client-org identity access to Fennec would otherwise be accepted, then
 * refused by `grantApp` at the moment the person is trying to get in — and the
 * person who could fix it is not the person hitting the error.
 */
export async function createInvitation(
  db: Db,
  input: CreateInvitationInput,
): Promise<CreatedInvitation> {
  const email = input.email.trim().toLowerCase();

  const orgRows = await db
    .select({ id: orgs.id, kind: orgs.kind, status: orgs.status })
    .from(orgs)
    .where(eq(orgs.id, input.orgId))
    .limit(1);
  const org = orgRows[0];
  if (!org) throw new InvitationRefused("org_not_found", `no organization ${input.orgId}`);
  if (org.status !== "active") {
    throw new InvitationRefused("org_not_active", `organization ${org.id} is ${org.status}.`);
  }

  for (const entry of input.apps) {
    if (!configuredApps().includes(entry.app)) {
      throw new InvitationRefused("app_not_configured", `${entry.app} is not configured on this installation. Configure its origin before inviting people to it.`);
    }
    if (!isGrantable(entry.app, org.kind)) {
      throw new InvitationRefused(
        "app_not_grantable_to_org",
        `${entry.app} may only be granted inside the home organization; ` +
          `${org.id} is a ${org.kind} org.`,
      );
    }
    if (!isRoleValid(entry.app, entry.role)) {
      throw new InvitationRefused(
        "role_not_in_app_vocabulary",
        `"${entry.role}" is not a role ${entry.app} understands.`,
      );
    }
  }

  // An invitation is only ever claimed by a first sign-in (`modules/signin/service.ts` step 2): an address that
  // already has an account signs in as that account and the invitation is never applied. Saying so here is the
  // difference between a link that silently does nothing and a pointer to the page that does the job.
  const [account] = await db.select({ id: identities.id }).from(identities).where(eq(identities.email, email)).limit(1);
  if (account) {
    throw new InvitationRefused(
      "already_has_account",
      `${email} already has an account here, so an invitation would do nothing. Change what they can use on their People record.`,
    );
  }

  const token = generateToken();
  const id = newId("inv");
  const expiresAt = new Date(Date.now() + LINK_TTL_MS.adminInvite);

  const replaced = await db.transaction(async (tx) => {
    // A second invitation to the same address is a re-issue (a lost link is never looked up), so the earlier open
    // ones are withdrawn with it: sign-in claims the oldest open invitation, so leaving them would make the new link
    // carry the old invitation's products. The caller is told, so a second invitation is never silent.
    const withdrawn = await tx
      .update(invitations)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(invitations.email, email), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)))
      .returning({ id: invitations.id, createdAt: invitations.createdAt, expiresAt: invitations.expiresAt });
    for (const old of withdrawn) {
      await writeAudit(tx, {
        actorIdentityId: input.actorIdentityId,
        action: "invitation.revoked",
        entityType: "invitation",
        entityId: old.id,
        after: { replacedBy: id },
      });
    }
    await tx.insert(invitations).values({
      id,
      email,
      orgId: input.orgId,
      name: input.name ?? null,
      tokenHash: hashToken(token, "invite"),
      invitedBy: input.actorIdentityId,
      apps: input.apps,
      expiresAt,
    });
    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: "invitation.created",
      entityType: "invitation",
      entityId: id,
      // The apps promised, not the token — an audit row must never carry a
      // credential, and this one is readable by every console admin for years.
      after: { email, orgId: input.orgId, apps: input.apps },
    });
    // Only the ones still usable count as replaced: an expired link already did nothing.
    return withdrawn.filter((old) => old.expiresAt.getTime() > Date.now()).map(({ id: oldId, createdAt }) => ({ id: oldId, createdAt }));
  });

  return {
    id,
    email,
    orgId: input.orgId,
    expiresAt,
    url: `${env().APP_ORIGIN.replace(/\/+$/, "")}/invite/${token}`,
    replaced,
  };
}

export interface PendingInvitation {
  id: string;
  email: string;
  name: string | null;
  orgId: string;
  orgName: string;
  apps: Array<{ app: string; role: string }>;
  expiresAt: Date;
  createdAt: Date;
}

export async function listPendingInvitations(
  db: DbOrTx,
  orgId?: string,
): Promise<PendingInvitation[]> {
  const conditions = [
    isNull(invitations.acceptedAt),
    isNull(invitations.revokedAt),
    gt(invitations.expiresAt, new Date()),
  ];
  if (orgId) conditions.push(eq(invitations.orgId, orgId));

  return db
    .select({
      id: invitations.id,
      email: invitations.email,
      name: invitations.name,
      orgId: invitations.orgId,
      orgName: orgs.name,
      apps: invitations.apps,
      expiresAt: invitations.expiresAt,
      createdAt: invitations.createdAt,
    })
    .from(invitations)
    .innerJoin(orgs, eq(invitations.orgId, orgs.id))
    .where(sql.join(conditions, sql` and `))
    .orderBy(desc(invitations.createdAt));
}

/**
 * Resolve a raw invite token to the row it names, refusing every dead state
 * with a code that says which one.
 *
 * The distinct refusals are for the invitee, not the developer: "this link has
 * already been used" and "this link expired" send a person to two different
 * next actions, and collapsing them into "invalid link" sends both to support.
 */
export async function findValidInvitation(
  db: DbOrTx,
  token: string,
): Promise<{
  id: string;
  email: string;
  name: string | null;
  orgId: string;
  apps: Array<{ app: string; role: string }>;
}> {
  const rows = await db
    .select()
    .from(invitations)
    .where(eq(invitations.tokenHash, hashToken(token, "invite")))
    .limit(1);

  const row = rows[0];
  if (!row) {
    throw new InvitationRefused("invitation_not_found", "That invitation link is not valid. Ask whoever invited you for a new one.");
  }
  if (row.acceptedAt) {
    throw new InvitationRefused(
      "invitation_used",
      "That invitation has already been used. Ask for a new one.",
    );
  }
  if (row.revokedAt) {
    throw new InvitationRefused("invitation_revoked", "That invitation was withdrawn or replaced by a newer one. Ask whoever invited you for the latest link.");
  }
  if (row.expiresAt.getTime() <= Date.now()) {
    throw new InvitationRefused(
      "invitation_expired",
      "That invitation has expired. Ask for a new one.",
    );
  }

  return {
    id: row.id,
    email: row.email,
    name: row.name,
    orgId: row.orgId,
    apps: row.apps,
  };
}

/**
 * Mark an invitation accepted by `identityId`.
 *
 * The email check is not redundant with the token: the token proves the bearer
 * has the link, and a link can be forwarded. An invitation names an address
 * because the apps it carries were authorized for *that person* — accepting it
 * from a different Google account would hand a colleague's Fennec grant to
 * whoever the link was pasted to.
 *
 * Conditional UPDATE rather than read-then-write, so two simultaneous accepts
 * cannot both win: the second matches no rows and is refused.
 */
export async function acceptInvitation(
  db: DbOrTx,
  invitationId: string,
  identityId: string,
  email: string,
): Promise<Array<{ app: string; role: string }>> {
  const rows = await db
    .select()
    .from(invitations)
    .where(eq(invitations.id, invitationId))
    .limit(1);
  const row = rows[0];
  if (!row) {
    throw new InvitationRefused("invitation_not_found", "That invitation link is not valid. Ask whoever invited you for a new one.");
  }
  if (row.email !== email.trim().toLowerCase()) {
    throw new InvitationRefused(
      "email_mismatch",
      `this invitation was issued to ${row.email}. Sign in with that address.`,
    );
  }

  const claimed = await db
    .update(invitations)
    .set({ acceptedAt: sql`now()`, acceptedIdentityId: identityId })
    .where(
      and(
        eq(invitations.id, invitationId),
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
        gt(invitations.expiresAt, new Date()),
      ),
    )
    .returning({ id: invitations.id });

  if (claimed.length === 0) {
    throw new InvitationRefused(
      "invitation_used",
      "that invitation has already been used or has expired.",
    );
  }

  await writeAudit(db, {
    actorIdentityId: identityId,
    action: "invitation.accepted",
    entityType: "invitation",
    entityId: invitationId,
    after: { identityId, apps: row.apps },
  });

  return row.apps;
}

export async function revokeInvitation(
  db: DbOrTx,
  invitationId: string,
  actorIdentityId: string | null,
): Promise<void> {
  const claimed = await db
    .update(invitations)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(invitations.id, invitationId), isNull(invitations.acceptedAt)))
    .returning({ id: invitations.id });

  if (claimed.length === 0) {
    throw new InvitationRefused(
      "invitation_not_found",
      "no pending invitation with that id: it may already have been accepted.",
    );
  }

  await writeAudit(db, {
    actorIdentityId,
    action: "invitation.revoked",
    entityType: "invitation",
    entityId: invitationId,
  });
}
