import { desc, eq, inArray } from "drizzle-orm";
import type { Role } from "@codefox/shared/access";
import type { DbOrTx } from "@/db/client";
import { partnerUsers } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { revokePartnerSessions } from "@/modules/portal/auth";

/**
 * Portal accounts, from the STAFF side (PRD P-1, and Bastian's "owners only" —
 * which is the `admin` role; Fennec retired the word `owner` in migration 0059).
 *
 * The partner-facing half of the portal lives in `modules/portal` and is
 * scoped to a partner session. This file is the other half: what an admin sees
 * and does on the partner detail page — who has a login, what state it is in,
 * and revoking it. It lives under `modules/partners` because that is what it
 * is about, and because `modules/portal` registers no MCP tools while this
 * read does.
 *
 * **Why there is a read tool here and no invite tool.** Issuing a portal
 * invite mints an external credential and posts it to an address. Exposing
 * that as an MCP tool would put "create a login for this email and send it" one
 * prompt injection away — a note on a lead is enough to try it. So the write
 * stays a button a person presses. Deliberate, not an oversight.
 *
 * The read ships, but **admin-gated**, and the reasoning that used to stand
 * here — that listing who has access "carries no such power" — was wrong twice
 * over. This is every portal user's email, name, state, invite expiry and last
 * sign-in, and the card that shows it on the partner page is admin-only. It sat
 * in the caller-less MCP read layer, where any member's key could call it
 * (minting a key is `requireUser`), which made the tool a way around the gate
 * the page enforces. It is bound through the per-caller layer now.
 */

export type PortalAccountState = "invited" | "invite_expired" | "active" | "disabled";

export interface PortalAccount {
  id: string;
  email: string;
  name: string;
  state: PortalAccountState;
  /** When the outstanding invite stops working. Null once it has been used. */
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

/** Everyone who can (or once could) sign in on behalf of one partner. */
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

  // The hash is read to derive the state and never emitted — the mapper names
  // every field it returns, as everywhere else on this boundary.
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
 * Each partner's portal standing in one word, for the Partners list: the most
 * usable state among its accounts (someone signed up, else an invite still
 * open, else an expired one, else revoked). A partner with no account is
 * absent. States only, no names or addresses; the page that shows those is
 * the admin's.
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
 * Revoke or restore one person's portal access. Bastian's call: admins only.
 *
 * Revoking deletes every session the account holds, so it takes effect on the
 * partner's next click rather than whenever their cookie happens to expire —
 * the point of revoking is usually that someone has left, and "in up to seven
 * days" is not an answer.
 *
 * Restoring clears the flag and nothing else. It does NOT restore a password or
 * mint an invite: whoever was locked out has to be invited again, deliberately,
 * which is one more place a mistaken un-revoke gets noticed.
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
