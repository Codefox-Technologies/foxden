import { desc, eq, inArray } from "drizzle-orm";
import type { Role } from "@codefox/shared/access";
import type { DbOrTx } from "@/db/client";
import { partnerUsers } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { revokePartnerSessions } from "@/modules/portal/auth";

/**
 * The staff side of the portal, for admins. There is deliberately no invite tool over MCP: an invite mints
 * an external credential and mails it, so a prompt injection in a note could create a login. The read is a
 * tool, but admin-only and bound through the per-caller layer: it holds every portal user's email, name
 * and last sign-in.
 */

export type PortalAccountState = "invited" | "invite_expired" | "active" | "disabled";

export interface PortalAccount {
  id: string;
  email: string;
  name: string;
  state: PortalAccountState;
  /** Null once it has been used. */
  inviteExpiresAt: Date | null;
  lastLoginAt: Date | null;
  createdAt: Date;
}

function accountState(row: {
  passwordHash: string | null;
  inviteExpiresAt: Date | null;
  disabledAt: Date | null;
}): PortalAccountState {
  if (row.disabledAt) return "disabled";
  if (row.passwordHash) return "active";
  // No password yet: the invite is the only way in, so its expiry is the state.
  if (row.inviteExpiresAt && row.inviteExpiresAt.getTime() > Date.now()) return "invited";
  return "invite_expired";
}

export async function listPartnerPortalAccounts(
  db: DbOrTx,
  partnerId: string,
): Promise<PortalAccount[]> {
  if (!partnerId) return [];
  const rows = await db
    .select({
      id: partnerUsers.id,
      email: partnerUsers.email,
      name: partnerUsers.name,
      passwordHash: partnerUsers.passwordHash,
      inviteExpiresAt: partnerUsers.inviteExpiresAt,
      disabledAt: partnerUsers.disabledAt,
      lastLoginAt: partnerUsers.lastLoginAt,
      createdAt: partnerUsers.createdAt,
    })
    .from(partnerUsers)
    .where(eq(partnerUsers.partnerId, partnerId))
    .orderBy(desc(partnerUsers.createdAt));

  // The hash is read to derive the state and must never be returned.
  return rows.map((r) => ({
    id: r.id,
    email: r.email,
    name: r.name,
    state: accountState(r),
    inviteExpiresAt: r.inviteExpiresAt,
    lastLoginAt: r.lastLoginAt,
    createdAt: r.createdAt,
  }));
}

/** Most usable first: the one state a list shows for a partner with several people. */
const STATE_RANK: Record<PortalAccountState, number> = { active: 0, invited: 1, invite_expired: 2, disabled: 3 };

/**
 * The most usable state among each partner's accounts; a partner with none is absent. States only, no
 * names or addresses: the page that shows those is the admin's.
 */
export async function portalStateByPartner(
  db: DbOrTx,
  partnerIds: string[],
): Promise<Map<string, PortalAccountState>> {
  const map = new Map<string, PortalAccountState>();
  if (partnerIds.length === 0) return map;
  const rows = await db
    .select({
      partnerId: partnerUsers.partnerId,
      passwordHash: partnerUsers.passwordHash,
      inviteExpiresAt: partnerUsers.inviteExpiresAt,
      disabledAt: partnerUsers.disabledAt,
    })
    .from(partnerUsers)
    .where(inArray(partnerUsers.partnerId, partnerIds));
  for (const r of rows) {
    const state = accountState(r);
    const held = map.get(r.partnerId);
    if (!held || STATE_RANK[state] < STATE_RANK[held]) map.set(r.partnerId, state);
  }
  return map;
}

type PortalAccountActor = { userId: string; role: Role };

/**
 * Admins only. Revoking deletes every session, so it takes effect on the partner's next click. Restoring
 * clears the flag and nothing else: no password, no invite, so the person has to be invited again.
 */
export async function setPortalAccountDisabled(
  tx: DbOrTx,
  input: { partnerUserId: string; disabled: boolean },
  actor: PortalAccountActor,
): Promise<{ ok: true }> {
  if (actor.role !== "admin") throw new Error("forbidden");

  const existing = (
    await tx
      .select({ id: partnerUsers.id, disabledAt: partnerUsers.disabledAt })
      .from(partnerUsers)
      .where(eq(partnerUsers.id, input.partnerUserId))
      .limit(1)
  )[0];
  if (!existing) throw new Error("portal_account_not_found");

  const disabledAt = input.disabled ? new Date() : null;
  await tx
    .update(partnerUsers)
    .set({ disabledAt, updatedAt: new Date() })
    .where(eq(partnerUsers.id, input.partnerUserId));

  if (input.disabled) await revokePartnerSessions(tx, input.partnerUserId);

  await writeAudit(tx, {
    actorUserId: actor.userId,
    action: input.disabled ? "portal.access_revoked" : "portal.access_restored",
    entityType: "partner_user",
    entityId: input.partnerUserId,
    before: { disabledAt: existing.disabledAt },
    after: { disabledAt },
  });
  return { ok: true };
}
