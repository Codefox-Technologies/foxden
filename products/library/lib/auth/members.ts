import { eq } from "drizzle-orm";
import { hasHumanManager, memberStatus } from "@codefox/shared/access";
import type { MemberInvitation, MemberInvitationResult } from "@codefox/shared/contracts/provision.ts";
import type { DbOrTx } from "@/lib/db/client";
import { audit, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { foldSignIn } from "@/lib/people/from-admin";
import { ensurePersonalSpace, findOrCreateSsoUser, needsSetup } from "./provision";

/** What an agent is called when Admin sent no name for it. */
export const DEFAULT_AGENT_NAME = "Agent";

export type InvitationAnswer = MemberInvitationResult | { error: "owner_unknown" };

const INVITED: MemberInvitationResult = { status: "invited", externalUserId: null };
const CONFLICT: MemberInvitationResult = { status: "conflict", externalUserId: null };

/**
 * Foxden Admin's member invitation (`POST /api/admin/members`), Library's half.
 *
 * One person per address: an existing account, active or switched off, is reported and left as it is
 * (its role is Library's, and a switched-off account is never switched back on). Library keeps no
 * invitation: a person's account is made at their first sign-in through Admin, in the organisation
 * Admin's assertion names; a new person's account is made now when a sign-in would make it (`receivePerson`),
 * else answered `invited` with nothing written.
 *
 * An agent never signs in, so its account is made now, a member with no password, and answered
 * `created`. It is filed in its owner's organisation with the owner as `owner_user_id`: what an agent
 * creates, its owner manages beside it. Its personal space is made with it
 * (design §12: an agent has its own personal space), named after it, the agent and its owner managing
 * it. The owner is named by their Library user id and nothing else; without an active person at that
 * id Library cannot place the agent (its personal space would have nobody to manage it, §5d), so it
 * answers `owner_unknown` and makes nothing. An address held by a person is a `conflict`: answered `exists`,
 * Admin would link the agent to that person, and the agent's key would act as them.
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
 * A person Admin vouches for (this call is signed with the feed's secret) gets the account their first browser
 * sign-in would make, now, so an AI assistant acting as them through the foxden gateway reaches Library before they
 * have ever opened it: the same `findOrCreateSsoUser`, then the role of Admin's grant as `foldSignIn` applies it at
 * sign-in, and their personal space. Answered `created`, so Admin links the id and the gateway starts reaching Library.
 * Where a sign-in would not make the account (an install still waiting for its first admin, or no organisation yet
 * holding the address's domain: Admin's assertion names it, this invitation does not), nothing is written and the
 * answer stays `invited`; the first browser sign-in then does it as before.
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
