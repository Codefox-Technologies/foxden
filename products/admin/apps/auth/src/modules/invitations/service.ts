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
 * **Creating an invitation returns a link and sends nothing**, so a server with no mail sender still onboards
 * people. Emailing it is a separate step an Owner asks for (`bring-in.ts`).
 * The token is shown once and never stored, only `hashToken(token, 'invite')` under this service's
 * `codefox-auth:` prefix, never Fennec's: that prefix stops one service's token from hashing to a valid row in
 * the other.
 */

export class InvitationRefused extends Error {
  readonly code: | "org_not_found"
      | "app_not_configured"
      | "org_not_active"
      | "app_not_grantable_to_org"
      | "role_not_in_app_vocabulary"
      | "invitation_not_found"
      | "invitation_expired"
      | "invitation_used"
      | "invitation_revoked"
      | "email_mismatch"
      | "already_has_account";
  constructor(
    code:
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
    this.code = code;
    this.name = "InvitationRefused";
  }
}

interface CreateInvitationInput {
  email: string;
  orgId: string;
  name?: string | null;
  /** Applied on accept. Each target app's own words, verbatim. */
  apps: Array<{ app: AppId; role: string }>;
  actorIdentityId: string | null;
}

interface CreatedInvitation {
  id: string;
  email: string;
  orgId: string;
  expiresAt: Date;
  /** Shown once and never recoverable: a lost link is issued again, not looked up. */
  url: string;
  /** This one replaces them, and their links no longer work. */
  replaced: Array<{ id: string; createdAt: Date }>;
}

/** Apart from {@link createInvitation}, so a pasted list is refused whole before the first person is written. */
export async function assertInvitable(db: DbOrTx, orgId: string, apps: ReadonlyArray<{ app: AppId; role: string }>): Promise<void> {
  const orgRows = await db
    .select({ id: orgs.id, kind: orgs.kind, status: orgs.status })
    .from(orgs)
    .where(eq(orgs.id, orgId))
    .limit(1);
  const org = orgRows[0];
  if (!org) throw new InvitationRefused("org_not_found", `no organization ${orgId}`);
  if (org.status !== "active") {
    throw new InvitationRefused("org_not_active", `organization ${org.id} is ${org.status}.`);
  }

  for (const entry of apps) {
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
}

/** The apps are checked **now**, not at accept time, when the person hitting the refusal could not fix it. */
export async function createInvitation(
  db: DbOrTx,
  input: CreateInvitationInput,
): Promise<CreatedInvitation> {
  const email = input.email.trim().toLowerCase();

  await assertInvitable(db, input.orgId, input.apps);

  // An invitation is only claimed by a first sign-in: an address that already has an account would never have it
  // applied.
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
    // Sign-in claims the oldest open invitation, so the earlier ones are withdrawn, or the new link would carry
    // their products. The caller is told.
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
      // The apps promised, never the token: every console admin can read this row.
      after: { email, orgId: input.orgId, apps: input.apps },
    });
    // An expired link already did nothing.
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

export async function openInvitationFor(
  db: DbOrTx,
  rawEmail: string,
): Promise<{ id: string; apps: Array<{ app: string; role: string }>; createdAt: Date; mailedAt: Date | null } | null> {
  const [row] = await db
    .select({ id: invitations.id, apps: invitations.apps, createdAt: invitations.createdAt, mailedAt: invitations.mailedAt })
    .from(invitations)
    .where(
      and(
        eq(invitations.email, rawEmail.trim().toLowerCase()),
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
        gt(invitations.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(invitations.createdAt))
    .limit(1);
  return row ?? null;
}

export async function markInvitationMailed(db: Db, invitationId: string, actorIdentityId: string | null): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.update(invitations).set({ mailedAt: sql`now()` }).where(eq(invitations.id, invitationId));
    await writeAudit(tx, { actorIdentityId, action: "invitation.mailed", entityType: "invitation", entityId: invitationId });
  });
}

interface PendingInvitation {
  id: string;
  email: string;
  name: string | null;
  orgId: string;
  orgName: string;
  apps: Array<{ app: string; role: string }>;
  expiresAt: Date;
  createdAt: Date;
  /** Null when the Owner took the link instead. */
  mailedAt: Date | null;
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
      mailedAt: invitations.mailedAt,
    })
    .from(invitations)
    .innerJoin(orgs, eq(invitations.orgId, orgs.id))
    .where(sql.join(conditions, sql` and `))
    .orderBy(desc(invitations.createdAt));
}

/** Each dead state has its own code: "already used" and "expired" need different next actions. */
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
 * The email check is not redundant with the token: a link can be forwarded, and the apps were authorized for
 * *that person*. A conditional UPDATE, so two simultaneous accepts cannot both win.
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
