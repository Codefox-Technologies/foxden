import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Role } from "@codefox/shared/access";
import type { MemberInvitationResult } from "@codefox/shared/contracts/provision.ts";
import type { Database } from "@/lib/db/client";
import { users } from "@/lib/db/schema";

/**
 * A person invitation writes nothing, and a switched-off account is reported and never switched back on.
 * An agent invitation answers `exists` only when the row at that address is itself an agent. A person's row
 * is `conflict`: reporting it would have Admin link the agent to that person, and the agent's token would
 * then act as them.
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
const DEFAULT_AGENT_NAME = "Agent";

/** Always a `member`, whatever Admin asked for: an admin agent would reach every admin-only tool through the gateway. */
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
