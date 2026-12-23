import { sql } from "drizzle-orm";
import type { MemberInvitationResult } from "@codefox/shared/contracts/provision.ts";
import { logAccess } from "@/lib/admin/access-log";
import type { DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { storedRole } from "./roles";

/**
 * A person's invitation writes nothing: Cape makes people at their first sign-in. An agent invitation that meets a person is a
 * `conflict`: reporting the person's id would have Admin link the agent to them, and its key would then act as them.
 */
export async function receiveMemberInvitation(
  db: DbOrTx,
  input: { email: string; role?: string; kind?: "person" | "agent"; name?: string | null },
): Promise<MemberInvitationResult> {
  const email = input.email.trim().toLowerCase();
  const [existing] = await db.select({ id: users.id, deactivatedAt: users.deactivatedAt, kind: users.kind })
    .from(users).where(sql`lower(${users.email}) = ${email}`).limit(1);
  if (existing) {
    if (input.kind === "agent" && existing.kind !== "agent") return AGENT_CONFLICT;
    return { status: "exists", externalUserId: existing.id, deactivated: existing.deactivatedAt !== null };
  }
  if (input.kind !== "agent") return { status: "invited", externalUserId: null };
  return provisionAgent(db, { email, requestedRole: input.role, name: input.name ?? null });
}

const AGENT_CONFLICT: MemberInvitationResult = { status: "conflict", externalUserId: null };

const DEFAULT_AGENT_NAME = "Agent";

/**
 * Always Cape's lowest role, whatever Admin asked for. Two invitations racing meet the unique email: the loser reports the winner's
 * row as `exists`, or `conflict` when a person's first sign-in won.
 */
export async function provisionAgent(
  db: DbOrTx,
  input: { email: string; requestedRole?: string; name: string | null },
): Promise<MemberInvitationResult> {
  const name = input.name?.trim() || DEFAULT_AGENT_NAME;
  const stored = storedRole("agent");
  const [made] = await db.insert(users)
    .values({ id: newId("usr"), email: input.email, name, ...stored, kind: "agent" })
    .onConflictDoNothing({ target: users.email })
    .returning({ id: users.id });
  if (!made) {
    const [winner] = await db.select({ id: users.id, deactivatedAt: users.deactivatedAt, kind: users.kind })
      .from(users).where(sql`lower(${users.email}) = ${input.email}`).limit(1);
    if (!winner || winner.kind !== "agent") return AGENT_CONFLICT;
    return { status: "exists", externalUserId: winner.id, deactivated: winner.deactivatedAt !== null };
  }
  await logAccess(db, {
    userId: null, app: "codefox-admin", action: "admin.agent.provision", subject: `user:${made.id}`,
    detail: { email: input.email, kind: "agent", ...(input.requestedRole && input.requestedRole !== "member" ? { requestedRole: input.requestedRole, clamped: true } : {}) },
  });
  return { status: "created", externalUserId: made.id };
}
