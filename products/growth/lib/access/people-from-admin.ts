import { eq, sql } from "drizzle-orm";
import { changeRoleLocked, MembershipError, type Role } from "@codefox/shared/access/membership.ts";
import {
  foldPeopleFromAdmin,
  foldSignInRole,
  roleFromGrant,
  type FoldMember,
  type PeopleFoldPort,
  type PeopleFoldResult,
} from "@codefox/shared/access/people-master.ts";
import { writeAudit, type Actor } from "@/lib/audit/write";
import { peopleManagedBy } from "@/lib/config/env";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";
import { liveGrants } from "./feed";

/**
 * People and their levels from Foxden Admin. With `PEOPLE_MANAGED_BY=admin` the level Admin grants becomes
 * `users.role` at each sign-in and on the worker's fold of the feed's grants, and Growth's own People doors are shut;
 * blank, none of this runs. Growth has no deactivation, so every person who can manage counts towards the
 * last-manager rule.
 */

/** Serializes level changes: a row lock would deadlock two demotions racing each other. */
const ROLE_LOCK = sql`select pg_advisory_xact_lock(hashtext('growth:users.role'))`;

/**
 * Set one person's level. It refuses lowering the last person who can manage (checked again under the lock) with
 * `LastAdminError`, an agent made a manager with `AgentAdminError`, and an unknown id with reason `not-found`. `by`
 * is who asked: the person, or Admin's fold (`system`).
 */
export async function changeRole(dbx: Db, userId: string, role: Role, by: Actor): Promise<boolean> {
  return dbx.transaction(async (tx) => {
    const outcome = await changeRoleLocked(
      {
        lock: async () => {
          await tx.execute(ROLE_LOCK);
        },
        members: async () => {
          const rows = await tx.select({ id: users.id, email: users.email, role: users.role, kind: users.kind }).from(users);
          return rows.map((r) => ({ ...r, status: "active" as const }));
        },
        write: async (target, next) => {
          await tx.update(users).set({ role: next }).where(eq(users.id, target.id));
          await writeAudit(tx, {
            actor: by,
            action: "user.role_changed",
            targetType: "user",
            targetId: target.id,
            meta: { from: target.role, to: next, ...(by.type === "system" ? { via: "codefox-admin" } : {}) },
          });
        },
      },
      userId,
      role,
    );
    return outcome.changed;
  });
}

async function setRoleFromAdmin(dbx: Db, userId: string, role: Role): Promise<void> {
  try {
    await changeRole(dbx, userId, role, { type: "system" });
  } catch (e) {
    if (e instanceof MembershipError && e.reason === "not-found") return;
    throw e;
  }
}

export interface PeopleDeps {
  listMembers(): Promise<readonly FoldMember[]>;
  liveGrants(): Promise<ReadonlyMap<string, { role: string; grantedAt: string }>>;
  setRole(userId: string, role: Role): Promise<void>;
}

const defaultDeps = (): PeopleDeps => ({
  listMembers: () => getDb().select({ id: users.id, role: users.role, kind: users.kind }).from(users),
  liveGrants,
  setRole: (userId, role) => setRoleFromAdmin(getDb(), userId, role),
});

export function growthPeoplePort(deps: PeopleDeps = defaultDeps()): PeopleFoldPort<FoldMember, { role: Role }> {
  return {
    listMembers: () => deps.listMembers(),
    liveGrants: () => deps.liveGrants(),
    mapGrant: roleFromGrant,
    applyRole: (userId, to) => deps.setRole(userId, to.role),
    // Unreachable: Growth deactivates nobody, so no member has a `disabledAt` for a grant to postdate.
    reactivate: async () => {},
    isRefusal: (e) => e instanceof MembershipError,
  };
}

export async function foldSignInRoleFromAdmin(
  userId: string,
  appRole: string | null | undefined,
  opts: { managedBy?: "admin" | "growth"; deps?: PeopleDeps } = {},
): Promise<boolean> {
  if ((opts.managedBy ?? peopleManagedBy()) !== "admin") return false;
  return foldSignInRole(growthPeoplePort(opts.deps), userId, appRole);
}

export async function syncPeopleFromAdmin(opts: { managedBy?: "admin" | "growth"; deps?: PeopleDeps } = {}): Promise<PeopleFoldResult> {
  if ((opts.managedBy ?? peopleManagedBy()) !== "admin") return { changed: 0, refused: 0, reactivated: 0 };
  return foldPeopleFromAdmin(growthPeoplePort(opts.deps));
}

export const PEOPLE_SYNC_MS = 5 * 60_000;

/** Only while Admin manages people. */
export async function enqueuePeopleSyncOnBoot(dbx: DbOrTx = getDb(), now = new Date()): Promise<void> {
  if (peopleManagedBy() !== "admin") return;
  await enqueueChainOnBoot(dbx, "people.sync_from_admin", `people.sync_from_admin:boot:${now.toISOString().slice(0, 16)}`);
}

/** Switching the key back to blank stops the chain at its next run. */
export async function runPeopleSync(jobId: string, now = new Date()): Promise<PeopleFoldResult> {
  if (peopleManagedBy() !== "admin") return { changed: 0, refused: 0, reactivated: 0 };
  await enqueueNextRun(getDb(), "people.sync_from_admin", jobId, new Date(now.getTime() + PEOPLE_SYNC_MS));
  return syncPeopleFromAdmin({ managedBy: "admin" });
}
