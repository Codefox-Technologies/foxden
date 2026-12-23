import { sql } from "drizzle-orm";
import { isRole, type Role } from "@codefox/shared/access";
import type { MemberInvitation, MemberInvitationResult } from "@codefox/shared/contracts/provision.ts";
import { systemActor, loadSystemPrincipal } from "@/lib/access/actor";
import { AGENT_CAPABILITIES } from "@/lib/access/capabilities";
import { isDomainError } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, type Tx } from "@/lib/db/tx";
import { staffPrincipalByEmail } from "@/lib/principals/by-email";
import { createPrincipal } from "@/lib/principals/commands";

/**
 * Admin's member invitation.
 * - A person this install doesn't know becomes an invitation, never a principal row, so an invited admin
 * does not count toward the last-admin rule until they sign in.
 * - An agent never signs in, so its principal is made here, at member level.
 * - An address that already has a principal of the same kind is left exactly as it is: no role, no name,
 * never a reactivation.
 * - An address held by the other kind is a `conflict`: nothing is made or linked, or the agent's key would
 * act as that human.
 * Staff only: a portal contact is never matched here.
 */

const INVITATION_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const STAFF_PEOPLE = ["member", "guest"];

/** What an agent is called when Admin sent no name for it. */
export const DEFAULT_AGENT_NAME = "Codefox agent";


/** Null on an install with no workspace yet (the route answers 409 `setup_required`). */
export async function receiveMemberInvitation(tx: Tx, invitation: MemberInvitation): Promise<MemberInvitationResult | null> {
  const email = invitation.email.trim().toLowerCase();
  const ws = await one<{ id: Id }>(tx, sql`SELECT id FROM workspace ORDER BY created_at LIMIT 1`);
  if (!ws) return null;

  // Serialised per address, so two invitations racing for one agent make one principal.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`sechura.invite:${email}`}))`);
  // A portal contact sharing the address is another identity.
  const staff = await staffPrincipalByEmail(tx, ws.id, email);
  const existing = staff && { id: staff.id, kind: staff.kind, deactivated_at: staff.deactivatedAt };

  if (invitation.role === "guest" && (invitation.kind === "agent" || (existing && existing.kind !== "guest")))
    return { status: "conflict", externalUserId: null };

  if (invitation.kind === "agent") {
    if (existing && existing.kind !== "agent") return { status: "conflict", externalUserId: null };
    if (existing) return { status: "exists", externalUserId: existing.id, deactivated: !!existing.deactivated_at };
    const system = systemActor(await loadSystemPrincipal(tx, ws.id));
    try {
      const made = await createPrincipal(tx, system, {
        kind: "agent",
        name: invitation.name?.trim() || DEFAULT_AGENT_NAME,
        email,
        key: await agentKey(tx, ws.id, email),
        // A member's, never more. `capabilitiesOf` also strips approve and manage from every machine channel.
        capabilities: [...AGENT_CAPABILITIES],
      });
      return { status: "created", externalUserId: made.id };
    } catch (e) {
      // The address is held by a portal contact: nothing made, nothing to link.
      if (isDomainError(e) && e.code === "validation") return { status: "conflict", externalUserId: null };
      throw e;
    }
  }

  if (existing && !STAFF_PEOPLE.includes(existing.kind)) return { status: "conflict", externalUserId: null };
  if (existing) return { status: "exists", externalUserId: existing.id, deactivated: !!existing.deactivated_at };
  await invite(tx, email, invitation);
  return { status: "invited", externalUserId: null };
}

async function invite(tx: Tx, email: string, invitation: MemberInvitation): Promise<void> {
  await tx.execute(sql`
    INSERT INTO member_invitation (email, role, identity_id, expires_at)
    VALUES (${email}, ${invitation.role}, ${invitation.identityId}, ${new Date(Date.now() + INVITATION_TTL_MS).toISOString()}::timestamptz)
    ON CONFLICT (email) DO UPDATE SET role = EXCLUDED.role, identity_id = EXCLUDED.identity_id,
      invited_at = now(), expires_at = EXCLUDED.expires_at`);
}

/**
 * Spent in the same transaction that makes the principal, so a failed insert keeps the invitation; the
 * DELETE's row lock stops two first sign-ins both claiming it. Only the Admin identity it was issued to
 * (`identityId`) gets its role: any other joins as a member and spends it, so a stale preset never
 * outlives that first sign-in.
 */
export async function claimInvitation(tx: Tx, email: string, identityId: string | null): Promise<Role | "guest" | null> {
  const row = await one<{ role: string; live: boolean; identity_id: string }>(tx, sql`
    DELETE FROM member_invitation WHERE email = ${email.trim().toLowerCase()}
    RETURNING role, expires_at > now() AS live, identity_id`);
  return row?.live && identityId !== null && row.identity_id === identityId && (isRole(row.role) || row.role === "guest") ? row.role : null;
}

/** From its address's local part: `ops-bot@agents.x` is `ops_bot`. */
async function agentKey(tx: Tx, workspaceId: Id, email: string): Promise<string> {
  const local = email.split("@")[0]!.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  const base = (/^[a-z]/.test(local) ? local : `agent_${local}`).slice(0, 56) || "agent";
  for (let n = 1; ; n++) {
    const key = n === 1 ? base : `${base}_${n}`;
    if (!(await one(tx, sql`SELECT 1 FROM principal WHERE workspace_id = ${workspaceId} AND key = ${key}`))) return key;
  }
}
