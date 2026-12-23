import { sql } from "drizzle-orm";
import type { MemberInvitation, MemberInvitationResult } from "@codefox/shared/contracts/provision.ts";
import { foldSignInRoleFromAdmin } from "@/lib/access/people-from-admin";
import { writeAudit } from "@/lib/audit/write";
import type { Db, DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { needsSetup } from "./bootstrap";
import { findOrCreateSsoUser } from "./sso";

/** A neutral word, not a vendor's. */
export const DEFAULT_AGENT_NAME = "Agent";

const INVITED: MemberInvitationResult = { status: "invited", externalUserId: null };
const CONFLICT: MemberInvitationResult = { status: "conflict", externalUserId: null };

async function byEmail(db: DbOrTx, email: string) {
  const [row] = await db.select({ id: users.id, kind: users.kind }).from(users).where(sql`lower(${users.email}) = ${email}`).limit(1);
  return row;
}

/**
 * Foxden Admin's member invitation (`member.invite`). One account per address, matched case-insensitively:
 * an existing one is reported (`exists`) and left as it is.
 * - A person gets the account their first sign-in through Admin would make, so an assistant acting for them reaches
 * Growth before they have opened it. Before first boot nothing is written (`invited`): the first manager is made only
 * as first boot says.
 * - An agent never signs in: its account is made now, always a member, with no password. An address a person holds is
 * a `conflict`: answered `exists`, Admin would link the agent to that person and the agent's key would act as them.
 */
export async function receiveMemberInvitation(
  db: Db,
  input: Pick<MemberInvitation, "email" | "name" | "kind" | "role">,
): Promise<MemberInvitationResult> {
  const email = input.email.trim().toLowerCase();
  const existing = await byEmail(db, email);
  if (existing) {
    if (input.kind === "agent" && existing.kind !== "agent") return CONFLICT;
    return { status: "exists", externalUserId: existing.id };
  }

  if (input.kind !== "agent") {
    if (await needsSetup(db)) return INVITED;
    const person = await findOrCreateSsoUser(db, { email, name: input.name ?? null });
    if ("refuse" in person || person.kind !== "person") return INVITED;
    await foldSignInRoleFromAdmin(person.id, input.role);
    return { status: "created", externalUserId: person.id };
  }

  const name = input.name?.trim() || DEFAULT_AGENT_NAME;
  const made = await db.transaction(async (tx) => {
    const [agent] = await tx
      .insert(users)
      .values({ id: newId("usr"), email, name, role: "member", kind: "agent" })
      .onConflictDoNothing({ target: users.email })
      .returning({ id: users.id });
    if (!agent) return null;
    await writeAudit(tx, { actor: { type: "system" }, action: "user.agent_added", targetType: "user", targetId: agent.id, meta: { via: "codefox-admin" } });
    return agent;
  });
  if (made) return { status: "created", externalUserId: made.id };
  // Two invitations at once: the loser reports the winner's agent, or refuses a person who got there first.
  const winner = (await byEmail(db, email))!;
  return winner.kind === "agent" ? { status: "exists", externalUserId: winner.id } : CONFLICT;
}
