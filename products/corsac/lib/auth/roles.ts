import { eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { sessions, users } from "@/lib/db/schema";
import type { User } from "./bootstrap";

/**
 * Role changes for existing users — the promotion path `/setup` deliberately
 * left out (spec §4: the first admin comes from first boot, and promotion is
 * "a deliberate act rather than a side effect of logging in"). Without this,
 * `bootstrapAdmin` is the only place `'admin'` is ever assigned: invites and
 * SSO both provision members, so a bootstrapped instance can never gain a
 * second admin.
 */

/**
 * The role vocabulary is the suite's, not Corsac's.
 *
 * Re-exported rather than re-declared so this product cannot drift from Arctic
 * and Fennec — which is not hypothetical: Fennec spelled the same two roles
 * `owner | member` for its whole life, and nothing noticed until somebody read
 * all three schemas side by side. This file must never grow a local union
 * again.
 */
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

/**
 * The last-admin refusal in Corsac's words. The class is the suite's
 * (`LastAdminError` from `@codefox/shared/access`); only the sentence is ours.
 */
function lastAdminError(action = "changing this role"): LastAdminError {
  return new LastAdminError(`This is the only manager: promote someone else before ${action}`);
}

/** An agent is a member and never anything else (0033); the CHECK refuses it too. */
const AGENT_ADMIN_WORDS = "An agent is always a member: it cannot be made a manager";

export class UserNotFoundError extends Error {
  constructor(ref: string) {
    super(`No user found for ${ref}`);
  }
}

/** Read a user back, for the idempotent paths that return without writing. */
async function requireUser(tx: DbOrTx, userId: string): Promise<User> {
  const [row] = await tx.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!row) throw new UserNotFoundError(userId);
  return row;
}

// App-wide advisory lock key for role changes. Distinct from bootstrap's.
const ROLE_LOCK_KEY = 874_233_902;

/**
 * Every account, reduced to the four fields the shared predicates read.
 *
 * **Both guards below now ask the same question of the same rows, and that is
 * the point.** They used to count admins with two hand-written queries that
 * quietly disagreed: `setUserRole` counted `role = 'admin'` and
 * `setUserActive` counted `role = 'admin' AND deactivated_at IS NULL`. So an
 * instance whose second admin had been switched off would refuse to
 * *deactivate* its last working admin — correctly — and happily *demote* them,
 * because the demotion tally still counted the switched-off one. Two doors into
 * the same room, one of them unlocked.
 *
 * `canChangeRole` and `canSetActive` come from `@codefox/shared/access`, so
 * Arctic and Fennec ask the identical question too.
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
 * Set a user's role. Promotion is unconditional for a person and refused for
 * an agent (`AgentAdminError`); demotion is refused when it would leave nobody
 * able to administer the instance.
 *
 * The order (lock, then snapshot, then verdict, then write) is
 * `changeRoleLocked`'s, from `@codefox/shared/access`. The lock is the same
 * advisory lock `bootstrapAdmin` uses as a device: row locks are the wrong
 * tool, because two admins demoting each other would each hold a lock on the
 * other's row and deadlock. An advisory lock has one contention point, so the
 * loser simply waits, re-counts, and gets a clean LastAdminError instead of a
 * Postgres deadlock abort.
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

/**
 * Same change, addressed by email — what the operator script takes. Matching is
 * case-insensitive for the reason `findOrCreateSsoUser` documents: `/setup` and
 * invites store the address as typed, so `Ty@Codefox.ai` is a real row.
 */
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
 * Switch an account off, or back on. Soft-disable is the only option: a user
 * who has minted an API key or sent an invite cannot be deleted (both FKs are
 * NO ACTION), and deleting them would take the audit trail naming them with
 * it. Their documents and every event about them are untouched.
 *
 * Deactivating also DELETES the user's sessions. The flag alone is enough —
 * `getSessionUser` stops resolving a deactivated user — but leaving live rows
 * behind means a re-activation silently hands back a browser session opened
 * before the account was switched off.
 *
 * Refuses to deactivate the last admin, on the same advisory lock and for the
 * same reason `setUserRole` refuses to demote them: an instance nobody can
 * administer. Re-activation is unconditional.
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
