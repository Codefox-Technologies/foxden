/**
 * Who the brain acts as (B1). Library-wide work acts as one agent identity (`users.kind = 'agent'`), never as a person and never as the system:
 *
 * - **With Foxden Admin connected**, the identity is an agent Admin provisioned (an admin adds it in Admin, grants it
 *   Vulpes, and Library receives it through the signed member invitation, lib/auth/members.ts), named by an admin
 *   here. Library never makes one of its own while Admin manages agents. Until one is named, the brain waits and says
 *   so; what it hears meanwhile (a call) is kept and filed once there is one.
 * - **On an install without Admin**, Library makes one local agent the first time the brain needs it, owned by the
 *   organisation's oldest active admin, with its personal space managed by them beside it, exactly as Admin's agents
 *   are filed (lib/auth/members.ts). An admin may name another agent instead.
 * - **It reads and writes as any agent of the organisation does**: the spaces it can open, raised by each space
 *   type's word for agents (0049, ruling D3), on channel `mcp`, under the run's session (lib/brain/runs.ts). It has no
 *   power an organisation's own Claude lacks. A narrowed space is reached only by a manager adding it as a member.
 * - **Suspended**, in Admin (the access feed says no) or here (switched off on People), it acts no more: every run
 *   stops at its next step.
 */
import { randomId } from "@codefox/shared/ids/index.ts";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { logAccessDecision, type AccessDecision } from "@codefox/shared/auth/grants.ts";
import { ensurePersonalSpace } from "@/lib/auth/provision";
import { adminConnected, env, type Env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { audit, brainOrgSettings, organisations, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import type { Viewer } from "@/lib/spaces/access";
import type { Actor } from "@/lib/write/access";

/** What the brain's own agent is called where Library makes it (an install without Admin). */
const LOCAL_BRAIN_NAME = "Brain";

/** Whether a session id is a brain run's (./runs.ts mints them; nothing a caller sends is one). */
const isBrainRun = (session: string | null | undefined): boolean => !!session && session.startsWith("brn_");

export type IdentityRefusal = "none" | "suspended" | "no-owner";

export const IDENTITY_WORDS: Record<IdentityRefusal, string> = {
  none: "The brain acts as an agent, and none is named yet: add an agent in Foxden Admin, grant it Vulpes, then name it in Settings, AI.",
  suspended: "The agent the brain acts as is switched off, so the brain does nothing. A manager switches it back on, or names another in Settings, AI.",
  "no-owner": "The brain's agent needs an active manager to answer for it, and there is none.",
};

export type BrainIdentity =
  | { ok: true; actor: Actor; viewer: Viewer; userId: string; name: string; email: string; madeHere: boolean }
  | { ok: false; why: IdentityRefusal; words: string };

export interface IdentityDeps {
  env?: Env;
  /** Admin's access decision for the agent (the feed Library folds); a test passes its own. */
  decide?: (userId: string) => Promise<AccessDecision>;
}

const refused = (why: IdentityRefusal): BrainIdentity => ({ ok: false, why, words: IDENTITY_WORDS[why] });

async function decideByFeed(userId: string): Promise<AccessDecision> {
  const { decideAccess } = await import("@/lib/access/feed");
  return decideAccess(userId);
}

/** The agent at `userId`, as the brain's identity, or why it cannot act. */
async function asIdentity(db: DbOrTx, organisationId: string, userId: string, madeHere: boolean, deps: IdentityDeps): Promise<BrainIdentity> {
  const [u] = await db
    .select({ id: users.id, kind: users.kind, name: users.name, email: users.email, deactivatedAt: users.deactivatedAt })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.organisationId, organisationId)));
  if (!u || u.kind !== "agent") return refused("none");
  if (u.deactivatedAt) return refused("suspended");
  if (!logAccessDecision(u.id, await (deps.decide ?? decideByFeed)(u.id))) return refused("suspended");
  return {
    ok: true,
    actor: { id: u.id, kind: "agent" },
    viewer: { id: u.id, organisationId, role: "member", kind: "agent" },
    userId: u.id,
    name: u.name,
    email: u.email,
    madeHere,
  };
}

/**
 * The identity the brain acts as in this organisation now, read at the moment it is needed: each step of a run asks
 * again, so an agent suspended mid-run stops the run there. On an install without Admin, the first call makes the
 * local agent.
 */
export async function brainIdentity(db: DbOrTx, organisationId: string, deps: IdentityDeps = {}): Promise<BrainIdentity> {
  const e = deps.env ?? env();
  const [row] = await db.select().from(brainOrgSettings).where(eq(brainOrgSettings.organisationId, organisationId));
  if (row?.identityUserId) return asIdentity(db, organisationId, row.identityUserId, row.madeHere, deps);
  if (adminConnected(e)) return refused("none");
  const made = await makeLocalIdentity(db, organisationId);
  return made ? asIdentity(db, organisationId, made, true, deps) : refused("no-owner");
}

/** The identity named, without making one: what a screen shows. */
export async function namedIdentity(db: DbOrTx, organisationId: string): Promise<{ userId: string; name: string; email: string; madeHere: boolean; active: boolean } | null> {
  const [row] = await db
    .select({ userId: users.id, name: users.name, email: users.email, madeHere: brainOrgSettings.madeHere, deactivatedAt: users.deactivatedAt })
    .from(brainOrgSettings)
    .innerJoin(users, and(eq(users.organisationId, brainOrgSettings.organisationId), eq(users.id, brainOrgSettings.identityUserId)))
    .where(eq(brainOrgSettings.organisationId, organisationId));
  return row ? { userId: row.userId, name: row.name, email: row.email, madeHere: row.madeHere, active: !row.deactivatedAt } : null;
}

/**
 * Whether the brain has an agent to act as, without making one: an active one named, or none yet on an install without
 * Admin (the first run makes it). What decides whether a screen offers what the brain does ("Brief me"), so a press is
 * never answered with "none is named yet".
 */
export async function brainMayAct(db: DbOrTx, organisationId: string, e: Env = env()): Promise<boolean> {
  const named = await namedIdentity(db, organisationId);
  return named ? named.active : !adminConnected(e);
}

/**
 * Every agent the organisation's brain has been named as, by id: the one named now and each named before it. The
 * record is the `brain.identity` audit rows (append-only, written by both ways an identity is named since the brain
 * began, `makeLocalIdentity` and `setBrainIdentity`, at the naming, before the brain acts as it); the run log adds any
 * agent a kept run acted as, for an identity set by hand in the database. Never by a name: two agents can share one,
 * and a name can change. Who has been the brain, never what the brain wrote: an agent named once may be a person's
 * own and act for them since, so whether a write was the brain's is `wroteAsBrain`.
 */
export async function brainAgentIds(db: DbOrTx, organisationId: string): Promise<Set<string>> {
  const rows = (await db.execute(sql`
    SELECT u.id FROM users u
     WHERE u.organisation_id = ${organisationId} AND u.kind = 'agent' AND u.id IN (
       SELECT b.identity_user_id FROM brain_org_settings b WHERE b.organisation_id = ${organisationId}
       UNION SELECT a.subject_id FROM audit a WHERE a.organisation_id = ${organisationId} AND a.action = 'brain.identity'
       UNION SELECT a.detail ->> 'was' FROM audit a WHERE a.organisation_id = ${organisationId} AND a.action = 'brain.identity'
       UNION SELECT r.actor_id FROM brain_runs r WHERE r.organisation_id = ${organisationId})`)) as unknown as Array<{ id: string }>;
  return new Set(rows.map((r) => r.id));
}

/**
 * Whether `authorId` wrote something as the brain, given the session it was written in: the agent named now
 * (`actorId`) by its id; an agent named before (`brainAgentIds`) only in one of the brain's runs, whose `brn_` session
 * only lib/brain/runs.ts mints and every write of a run carries. What an earlier agent wrote in any other session it
 * wrote for its own person, and is never the brain's.
 */
export function wroteAsBrain(brain: { actorId: string | null; ids: ReadonlySet<string> }, authorId: string, session: string | null | undefined): boolean {
  return authorId === brain.actorId || (brain.ids.has(authorId) && isBrainRun(session));
}

/** `wroteAsBrain` for one write, read now: the agent named, and every agent named before. */
export async function writtenByBrain(db: DbOrTx, organisationId: string, authorId: string, session: string | null | undefined): Promise<boolean> {
  const named = await namedIdentity(db, organisationId);
  return wroteAsBrain({ actorId: named?.userId ?? null, ids: await brainAgentIds(db, organisationId) }, authorId, session);
}

/**
 * Makes the organisation's local agent, owned by its oldest active admin, and names it, once: two runs at once take
 * the organisation's lock, and the second finds the first's. Null when there is no admin to answer for it.
 */
async function makeLocalIdentity(db: DbOrTx, organisationId: string): Promise<string | null> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`brain-identity:${organisationId}`}))`);
    const [named] = await tx.select({ id: brainOrgSettings.identityUserId }).from(brainOrgSettings).where(eq(brainOrgSettings.organisationId, organisationId));
    if (named?.id) return named.id;
    const [owner] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.organisationId, organisationId), eq(users.kind, "person"), eq(users.role, "admin"), isNull(users.deactivatedAt)))
      .orderBy(asc(users.createdAt), asc(users.id))
      .limit(1);
    const [org] = await tx.select({ domain: organisations.domain }).from(organisations).where(eq(organisations.id, organisationId));
    if (!owner || !org) return null;
    // An address on no domain anyone signs in with (§5b's rule), unique across the install.
    const taken = async (email: string) => (await tx.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1)).length > 0;
    let email = `brain@agents.${org.domain}`;
    if (await taken(email)) email = `brain-${randomId(8).toLowerCase()}@agents.${org.domain}`;
    const id = newId("usr");
    await tx.insert(users).values({ id, organisationId, kind: "agent", ownerUserId: owner.id, email, name: LOCAL_BRAIN_NAME, role: "member" });
    await ensurePersonalSpace(tx, { id, organisationId, email }, { name: LOCAL_BRAIN_NAME, beside: owner.id });
    await tx
      .insert(brainOrgSettings)
      .values({ organisationId, identityUserId: id, madeHere: true })
      .onConflictDoUpdate({ target: brainOrgSettings.organisationId, set: { identityUserId: id, madeHere: true, updatedAt: new Date() } });
    await tx.insert(audit).values({ id: newId("aud"), organisationId, actorId: null, action: "brain.identity", subjectKind: "user", subjectId: id, detail: { made: true, owner: owner.id } });
    return id;
  });
}

export class IdentityRefused extends Error {}

/** An admin names the agent the brain acts as: an active agent of the organisation. Answers whether it changed. */
export async function setBrainIdentity(db: DbOrTx, admin: Viewer, userId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [me] = await tx.select({ kind: users.kind, role: users.role }).from(users).where(and(eq(users.id, admin.id), eq(users.organisationId, admin.organisationId)));
    if (me?.kind !== "person" || me.role !== "admin") throw new IdentityRefused("Only a manager, a person, names the agent the brain acts as.");
    const [agent] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, userId), eq(users.organisationId, admin.organisationId), eq(users.kind, "agent"), isNull(users.deactivatedAt)));
    if (!agent) throw new IdentityRefused("Name an active agent of this organisation: People lists them (an agent is added in Foxden Admin).");
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`brain-identity:${admin.organisationId}`}))`);
    const [was] = await tx.select({ id: brainOrgSettings.identityUserId }).from(brainOrgSettings).where(eq(brainOrgSettings.organisationId, admin.organisationId));
    if (was?.id === userId) return false;
    const set = { identityUserId: userId, madeHere: false, updatedBy: admin.id, updatedAt: new Date() };
    await tx.insert(brainOrgSettings).values({ organisationId: admin.organisationId, ...set }).onConflictDoUpdate({ target: brainOrgSettings.organisationId, set });
    await tx.insert(audit).values({ id: newId("aud"), organisationId: admin.organisationId, actorId: admin.id, action: "brain.identity", subjectKind: "user", subjectId: userId, detail: { was: was?.id ?? null } });
    // A call that waited for an agent to act as is filed now, within its days (H3).
    await (await import("./listen/sweep")).askWaitingAgain(tx, admin.organisationId, set.updatedAt);
    // Moments' events parked for want of an agent are handled again (H11).
    await (await import("./moments/receive")).requeueParked(tx, admin.organisationId, set.updatedAt);
    return true;
  });
}
