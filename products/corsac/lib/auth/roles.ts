import { eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { sessions, users } from "@/lib/db/schema";
import type { User } from "./bootstrap";

/** The only way an instance gains a second admin: signing in never promotes anyone. */

/** The suite's vocabulary, re-exported. Never declare a local union here. */
import {
  AgentAdminError,
  canSetActive,
  changeRoleLocked,
  LastAdminError,
  MembershipError,
  memberStatus,
  type Member,
  type Role,
} from "@codefox/shared/access";

export { ROLES, isRole, type Role } from "@codefox/shared/access";

/** The class is the suite's; only the sentence is ours. */
function lastAdminError(action = "changing this role"): LastAdminError {
  return new LastAdminError(`This is the only manager: promote someone else before ${action}`);
}

/** An agent is a member and never anything else; the CHECK refuses it too. */
const AGENT_ADMIN_WORDS = "An agent is always a member: it cannot be made a manager";

export class UserNotFoundError extends Error {
  constructor(ref: string) {
    super(`No user found for ${ref}`);
  }
}

async function requireUser(tx: DbOrTx, userId: string): Promise<User> {
  const [row] = await tx.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!row) throw new UserNotFoundError(userId);
  return row;
}

// Advisory lock key for role changes. Must differ from bootstrap's.
const ROLE_LOCK_KEY = 874_233_902;

/**
 * Both guards below must judge the same rows: with a tally of their own, one would count a switched-off admin
 * and let the last working one be demoted.
 */
async function memberSnapshot(tx: DbOrTx): Promise<Member[]> {
  const rows = await tx
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      kind: users.kind,
      deactivatedAt: users.deactivatedAt,
    })
    .from(users);
  return rows.map((r) => ({
    id: r.id,
    email: r.email,
    name: r.name,
    role: r.role,
    kind: r.kind,
    status: memberStatus({ deactivatedAt: r.deactivatedAt }),
  }));
}

/**
 * Demotion is refused when it would leave nobody able to administer the instance. An advisory lock, not row
 * locks: two admins demoting each other would each lock the other's row and deadlock. The order (lock,
 * snapshot, verdict, write) is `changeRoleLocked`'s.
 */
export async function setUserRole(db: DbOrTx, userId: string, role: Role): Promise<User> {
  return db.transaction(async (tx) => {
    let updated: User | undefined;
    try {
      const outcome = await changeRoleLocked(
        {
          lock: async () => {
            await tx.execute(sql`select pg_advisory_xact_lock(${ROLE_LOCK_KEY})`);
          },
          members: () => memberSnapshot(tx),
          write: async (_target, next) => {
            [updated] = await tx.update(users).set({ role: next }).where(eq(users.id, userId)).returning();
          },
        },
        userId,
        role,
      );
      // Idempotent: no write, no event, and no guard to trip.
      if (!outcome.changed) return requireUser(tx, userId);
    } catch (e) {
      if (e instanceof LastAdminError) throw lastAdminError();
      if (e instanceof AgentAdminError) throw new AgentAdminError(AGENT_ADMIN_WORDS);
      if (e instanceof MembershipError && e.reason === "not-found") throw new UserNotFoundError(userId);
      throw e;
    }
    return updated!;
  });
}

/** Matched case-insensitively: `/setup` and invites store the address as typed. */
export async function setUserRoleByEmail(db: DbOrTx, email: string, role: Role): Promise<User> {
  const wanted = email.trim().toLowerCase();
  const [target] = await db
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(${users.email}) = ${wanted}`)
    .limit(1);
  if (!target) throw new UserNotFoundError(email);
  return setUserRole(db, target.id, role);
}

/**
 * Soft-disable is the only option: deleting a user would take the audit trail naming them with it.
 * Deactivating also deletes their sessions, or a re-activation would hand back a browser session opened
 * before. The last admin is refused, on the same lock as `setUserRole`.
 */
export async function setUserActive(db: DbOrTx, userId: string, active: boolean): Promise<User> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${ROLE_LOCK_KEY})`);
    const verdict = canSetActive(await memberSnapshot(tx), userId, active);
    if (!verdict.allowed) {
      if (verdict.reason === "not-found") throw new UserNotFoundError(userId);
      if (verdict.reason === "no-op") return requireUser(tx, userId);
      throw lastAdminError("deactivating them");
    }

    const [updated] = await tx
      .update(users)
      .set({ deactivatedAt: active ? null : new Date() })
      .where(eq(users.id, userId))
      .returning();
    if (!active) await tx.delete(sessions).where(eq(sessions.userId, userId));
    return updated!;
  });
}
