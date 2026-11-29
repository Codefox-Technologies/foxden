import { sql } from "drizzle-orm";
import type { ProvisionRefusal } from "@codefox/shared/auth/codefox-callback.ts";
import type { MemberInvitation, MemberInvitationResult } from "@codefox/shared/contracts/provision.ts";
import { writeAudit } from "@/lib/audit/write";
import type { DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

/** What an agent is called when Admin sent no name for it: a neutral word, not a vendor's. */
export const DEFAULT_AGENT_NAME = "Agent";

/** The refusal every sign-in door gives an agent. Admin's word for it, so a log line reads the same in both. */
export const AGENT_CANNOT_SIGN_IN = "agent_cannot_sign_in";

/** What a sign-in leg's provisioning returns for an agent's address: `/login?error=agent_cannot_sign_in`. */
export const AGENT_SIGN_IN_REFUSAL: ProvisionRefusal<typeof AGENT_CANNOT_SIGN_IN> = Object.freeze({
  refuse: AGENT_CANNOT_SIGN_IN,
});

/** An agent invitation that met a person's address: nothing created, nothing to link. */
const CONFLICT: MemberInvitationResult = { status: "conflict", externalUserId: null };

/**
 * Codefox Admin's member invitation (`POST /api/admin/members`), Pampas' half.
 *
 * Pampas keeps no invitation: a person's account is made at their first
 * sign-in, so a new person is answered `invited` and nothing is written (Admin
 * sends Pampas only agents, but an older or hand-built sender is safe). One
 * person per address, matched case-insensitively: an existing row is reported
 * and left as it is.
 *
 * An agent never signs in, so its row is made now: a `member` whatever Admin
 * asked for (an admin agent would count towards the last-admin guard and reach
 * Settings), no password, `kind = 'agent'`, answered `created`. An address held
 * by a person is a `conflict`, answered with no user id: answered `exists`,
 * Admin would link the agent to that person and the agent's key would act as
 * them, with their role.
 */
export async function receiveMemberInvitation(
  db: DbOrTx,
  input: Pick<MemberInvitation, "email" | "name" | "kind">,
): Promise<MemberInvitationResult> {
  const email = input.email.trim().toLowerCase();
  const existing = await byEmail(db, email);
  if (existing) {
    if (input.kind === "agent" && existing.kind !== "agent") return CONFLICT;
    return { status: "exists", externalUserId: existing.id };
  }
  if (input.kind !== "agent") return { status: "invited", externalUserId: null };

  const name = input.name?.trim() || DEFAULT_AGENT_NAME;
  const made = await db.transaction(async (tx) => {
    const [agent] = await tx
      .insert(users)
      .values({ id: newId("usr"), email, name, role: "member", kind: "agent" })
      .onConflictDoNothing({ target: users.email })
      .returning({ id: users.id });
    if (!agent) return null;
    await writeAudit(tx, {
      actor: { type: "system" },
      action: "user.agent_provisioned",
      targetType: "user",
      targetId: agent.id,
      meta: { via: "codefox-admin" },
    });
    return agent;
  });
  if (made) return { status: "created", externalUserId: made.id };

  // Two invitations at once: the loser reports the winner's agent, or refuses a person who got there first.
  const winner = (await byEmail(db, email))!;
  return winner.kind === "agent" ? { status: "exists", externalUserId: winner.id } : CONFLICT;
}

async function byEmail(db: DbOrTx, email: string) {
  const [row] = await db
    .select({ id: users.id, kind: users.kind })
    .from(users)
    .where(sql`lower(${users.email}) = ${email}`)
    .limit(1);
  return row;
}
