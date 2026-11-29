import { sql } from "drizzle-orm";
import type { MemberInvitationResult } from "@codefox/shared/contracts/provision.ts";
import { logAccess } from "@/lib/admin/access-log";
import type { DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { storedRole } from "./roles";

/**
 * Codefox Admin's "invite this person / make this agent" (`POST /api/admin/members`).
 *
 * Cape provisions people at their first sign-in (`findOrCreateSsoUser`), so a person's invitation writes nothing and
 * is answered `invited`. An existing row is reported and left exactly as it is, except that an agent invitation never
 * meets a person: that is `conflict`, because reporting the person's id would have Admin link the agent to them and
 * its key would then act as them, with their role.
 *
 * An agent never signs in to claim anything, so its row is made here (`provisionAgent`) and answered `created`. "Agent"
 * is the principal kind (0089), not Cape's call-centre role of the same name; the owner Admin may name is ignored,
 * Cape having no owner concept.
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

/** An agent invitation that met a person's address: nothing created, nothing to link. */
const AGENT_CONFLICT: MemberInvitationResult = { status: "conflict", externalUserId: null };

/** What an agent is called when Admin sent no name for it. */
export const DEFAULT_AGENT_NAME = "Agent";

/**
 * Create the agent's row: no password, no invitation, `kind: "agent"`, and always Cape's lowest role (a call-centre
 * agent: `member`, not a team lead), whatever Admin asked for. Audited as Codefox Admin. Two invitations racing meet
 * the unique email: the loser reports the winner's row as `exists`, or `conflict` when a person's first sign-in won.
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
