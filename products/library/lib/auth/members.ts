import { eq } from "drizzle-orm";
import { hasHumanManager, memberStatus } from "@codefox/shared/access";
import type { MemberInvitation, MemberInvitationResult } from "@codefox/shared/contracts/provision.ts";
import type { DbOrTx } from "@/lib/db/client";
import { audit, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { foldSignIn } from "@/lib/people/from-admin";
import { ensurePersonalSpace, findOrCreateSsoUser, needsSetup } from "./provision";

const DEFAULT_AGENT_NAME = "Agent";

export type InvitationAnswer = MemberInvitationResult | { error: "owner_unknown" };

const INVITED: MemberInvitationResult = { status: "invited", externalUserId: null };
const CONFLICT: MemberInvitationResult = { status: "conflict", externalUserId: null };

/**
 * Foxden Admin's member invitation. An existing account, active or switched off, is reported and left as
 * it is: never switched back on. A new person's account is made now when a sign-in would make it
 * (`receivePerson`), else answered `invited` with nothing written.
 * An agent never signs in, so its account and personal space are made now, in its owner's organisation.
 * Without an active owner at that Library user id it answers `owner_unknown` and makes nothing. An address
 * held by a person is a `conflict`: answered `exists`, Admin would link the agent to that person, and the
 * agent's key would act as them.
 */
export async function receiveMemberInvitation(
  db: DbOrTx,
  input: Pick<MemberInvitation, "email" | "name" | "kind" | "ownerAppUserId"> & Partial<Pick<MemberInvitation, "role">>,
): Promise<InvitationAnswer> {
  const email = input.email.trim().toLowerCase();
  const existing = await byEmail(db, email);
  if (existing) {
    if (input.kind === "agent" && existing.kind !== "agent") return CONFLICT;
    return { status: "exists", externalUserId: existing.id, deactivated: existing.deactivatedAt !== null };
  }
  if (input.kind === "person") return receivePerson(db, input);

  const [owner] = input.ownerAppUserId
    ? await db.select({ id: users.id, organisationId: users.organisationId, kind: users.kind, deactivatedAt: users.deactivatedAt }).from(users).where(eq(users.id, input.ownerAppUserId)).limit(1)
    : [];
  if (!owner || owner.kind !== "person") return { error: "owner_unknown" };
  // The personal space's first rows, the agent and its owner managing, must keep an active person managing.
  const managers = [
    { id: "agent", right: "manage" as const, status: "active" as const, agent: true },
    { id: owner.id, right: "manage" as const, status: memberStatus(owner), agent: false },
  ];
  if (!hasHumanManager(managers)) return { error: "owner_unknown" };
  const name = input.name?.trim() || DEFAULT_AGENT_NAME;

  const made = await db.transaction(async (tx) => {
    const [agent] = await tx
      .insert(users)
      .values({ id: newId("usr"), organisationId: owner.organisationId, kind: "agent", ownerUserId: owner.id, email, name, role: "member" })
      .onConflictDoNothing({ target: users.email })
      .returning({ id: users.id });
    if (!agent) return null;
    await tx.insert(audit).values({
      id: newId("aud"),
      organisationId: owner.organisationId,
      actorId: null,
      action: "user.added",
      subjectKind: "user",
      subjectId: agent.id,
      detail: { via: "codefox-admin", kind: "agent", owner: owner.id },
    });
    await ensurePersonalSpace(tx, { id: agent.id, organisationId: owner.organisationId, email }, { name, beside: owner.id });
    return agent;
  });
  if (made) return { status: "created", externalUserId: made.id };

  // Two invitations at once: the loser reports the winner's agent, or refuses a person who got there first.
  const winner = (await byEmail(db, email))!;
  return winner.kind === "agent" ? { status: "exists", externalUserId: winner.id, deactivated: winner.deactivatedAt !== null } : CONFLICT;
}

/**
 * Makes the account the person's first browser sign-in would make, so an assistant can act as them before
 * they have ever opened Library. Where a sign-in would not make it (no first admin yet, or no organisation
 * holding the address's domain), nothing is written and the answer stays `invited`.
 */
async function receivePerson(db: DbOrTx, input: Pick<MemberInvitation, "email" | "name"> & Partial<Pick<MemberInvitation, "role">>): Promise<InvitationAnswer> {
  const email = input.email.trim().toLowerCase();
  if (await needsSetup(db)) return INVITED;
  const user = await findOrCreateSsoUser(db, { email, name: input.name });
  if ("refuse" in user || user.kind !== "person") return INVITED;
  await foldSignIn(db, user.id, input.role);
  await ensurePersonalSpace(db, user);
  return { status: "created", externalUserId: user.id };
}

async function byEmail(db: DbOrTx, email: string) {
  const [row] = await db.select({ id: users.id, kind: users.kind, deactivatedAt: users.deactivatedAt }).from(users).where(eq(users.email, email)).limit(1);
  return row;
}
