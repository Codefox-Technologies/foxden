import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Role } from "@codefox/shared/access";
import type { MemberInvitationResult } from "@codefox/shared/contracts/provision.ts";
import type { Database } from "@/lib/db/client";
import { users } from "@/lib/db/schema";

/**
 * Codefox Admin's member invitation (`POST /api/admin/members`).
 *
 * Culpeo's people are made at their first sign-in with Codefox (`provisionCodefoxUser`), so a **person**
 * invitation writes nothing and answers `invited` (or `exists`, with the id, when the row is already there; a
 * switched-off account is reported and never switched back on). Admin does not send persons here today.
 *
 * An **agent** never signs in to claim anything, so its row is made here and now and the answer is `created`.
 * An agent invitation is answered `exists` only when the row at that address is itself an agent: a person's row
 * is `conflict`, left alone, because reporting it would have Admin link the agent to that person and the agent's
 * token would then act as them, with their role.
 */
export async function receiveMemberInvitation(
  db: Database,
  input: { email: string; role: Role; kind?: "person" | "agent"; name?: string | null },
): Promise<MemberInvitationResult> {
  const email = input.email.trim().toLowerCase();
  const [existing] = await db
    .select({ id: users.id, status: users.status, kind: users.kind })
    .from(users)
    .where(sql`lower(${users.email}) = ${email}`)
    .limit(1);
  if (existing) {
    if (input.kind === "agent" && existing.kind !== "agent") return AGENT_CONFLICT;
    return { status: "exists", externalUserId: existing.id, deactivated: existing.status === "deactivated" };
  }
  if (input.kind === "agent") return provisionAgent(db, { email, name: input.name ?? null, requestedRole: input.role });
  return { status: "invited", externalUserId: null };
}

/** An agent invitation that met a person's address: nothing created, nothing to link. */
const AGENT_CONFLICT: MemberInvitationResult = { status: "conflict", externalUserId: null };

/** What an agent is called when Admin sent no name for it: a neutral word, not a vendor's. */
export const DEFAULT_AGENT_NAME = "Agent";

/**
 * Create the agent's user row: no password, `kind: "agent"`, active, a `member`.
 *
 * Culpeo has two roles and `admin` is the only one that administers anything, so the lowest (and only
 * non-administrator) role is `member`, whatever Admin asked for: an admin agent would reach every admin-only
 * tool through the suite gateway, and 0032's CHECK refuses one anyway. The audit row is authored by Codefox
 * Admin (a null actor with `source: "codefox-admin"`, as role changes folded from Admin are) and records what
 * was asked when it was clamped. Two invitations racing meet the unique email: the loser reports the winner's
 * row as `exists`, or `conflict` when a person's first sign-in won.
 */
async function provisionAgent(
  db: Database,
  input: { email: string; name: string | null; requestedRole: Role },
): Promise<MemberInvitationResult> {
  const { email } = input;
  const name = input.name?.trim() || DEFAULT_AGENT_NAME;
  const role: Role = "member";
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const made = await tx
      .insert(users)
      .values({ id: randomUUID(), email, name, passwordHash: null, role, kind: "agent", status: "active" })
      .onConflictDoNothing({ target: users.email })
      .returning({ id: users.id });
    const created = made[0];
    if (!created) {
      const [winner] = await tx
        .select({ id: users.id, status: users.status, kind: users.kind })
        .from(users)
        .where(sql`lower(${users.email}) = ${email}`)
        .limit(1);
      if (!winner || winner.kind !== "agent") return AGENT_CONFLICT;
      return { status: "exists" as const, externalUserId: winner.id, deactivated: winner.status === "deactivated" };
    }
    await tx.execute(sql`
      insert into audit_events (id, actor_user_id, action, details)
      values (${randomUUID()}, null, 'staff_agent_provisioned',
        ${JSON.stringify({
          targetId: created.id, email, role, source: "codefox-admin",
          ...(input.requestedRole !== role ? { requestedRole: input.requestedRole, clamped: true } : {}),
        })}::jsonb)
    `);
    return { status: "created" as const, externalUserId: created.id };
  });
}
