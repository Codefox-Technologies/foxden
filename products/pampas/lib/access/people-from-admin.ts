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
import { writeAudit } from "@/lib/audit/write";
import { peopleManagedBy } from "@/lib/config/env";
import { db, type Db, type DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";
import { liveGrants } from "./feed";

/**
 * People managed in Codefox Admin (`PEOPLE_MANAGED_BY=admin`), Pampas' half of
 * `@codefox/shared/access/people-master.ts`.
 *
 * Blank (`pampas`), nothing here does anything: Pampas takes admission only,
 * a new account is always `member`, and promotion is `scripts/provision-admin.ts`.
 * With `admin`, the word Admin grants for `pampas` becomes `users.role` at each
 * Codefox sign-in (the assertion's `app_role`) and on the worker's fold of the
 * feed's live grants (`people.sync_from_admin`).
 *
 * Pampas has no People page, no invitation and no deactivation, so there are
 * no local doors to shut and nobody to switch back on: `reactivate` is never
 * reached, since no row carries a `disabledAt`. What it does have is the one
 * write below, which keeps the suite's last-admin rule under a lock and audits
 * each change as the system, `via: "codefox-admin"`.
 */

/** Serializes role writes: a row lock would deadlock two demotions racing each other. */
const ROLE_LOCK = sql`select pg_advisory_xact_lock(hashtext('pampas:users.role'))`;

/**
 * Set one person's role to what Admin granted, through the suite's
 * `changeRoleLocked`: it refuses demoting the last admin (re-checked under the
 * lock) with the shared `LastAdminError`; an unchanged row is a no-op, and a
 * missing row stays the silent no-op it always was here. Every Pampas user is
 * active (there is no deactivation), so every admin counts.
 */
export async function setRoleFromAdmin(dbx: Db, userId: string, role: Role): Promise<void> {
  try {
    await dbx.transaction(async (tx) => {
      await changeRoleLocked(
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
              actor: { type: "system" },
              action: "user.role_changed",
              targetType: "user",
              targetId: target.id,
              meta: { from: target.role, to: next, via: "codefox-admin" },
            });
          },
        },
        userId,
        role,
      );
    });
  } catch (e) {
    if (e instanceof MembershipError && e.reason === "not-found") return;
    throw e;
  }
}

type Target = { role: Role };

/** What the port reads and writes through; the defaults are the database and the access feed. */
export interface PeopleDeps {
  listMembers(): Promise<readonly FoldMember[]>;
  liveGrants(): Promise<ReadonlyMap<string, { role: string; grantedAt: string }>>;
  setRole(userId: string, role: Role): Promise<void>;
}

const defaultDeps = (): PeopleDeps => ({
  listMembers: () => db.select({ id: users.id, role: users.role, kind: users.kind }).from(users),
  liveGrants,
  setRole: (userId, role) => setRoleFromAdmin(db, userId, role),
});

/** The fold's port over Pampas: its `admin | member` roles are the suite's, so the plain `roleFromGrant`. */
export function pampasPeoplePort(deps: PeopleDeps = defaultDeps()): PeopleFoldPort<FoldMember, Target> {
  return {
    listMembers: () => deps.listMembers(),
    liveGrants: () => deps.liveGrants(),
    mapGrant: roleFromGrant,
    applyRole: (userId, to) => deps.setRole(userId, to.role),
    // Unreachable: Pampas deactivates nobody, so no member has a `disabledAt` for a grant to postdate.
    reactivate: async () => {},
    // Last admin (or an agent made admin): the shared refusals, never a missing row (setRoleFromAdmin swallows that).
    isRefusal: (e) => e instanceof MembershipError,
  };
}

/** At a Codefox sign-in: the assertion's `app_role` becomes the row's, while Admin manages people. */
export async function foldSignInRoleFromAdmin(
  userId: string,
  appRole: string | null | undefined,
  opts: { managedBy?: "admin" | "pampas"; deps?: PeopleDeps } = {},
): Promise<boolean> {
  if ((opts.managedBy ?? peopleManagedBy()) !== "admin") return false;
  return foldSignInRole(pampasPeoplePort(opts.deps), userId, appRole);
}

/** The worker's fold (`people.sync_from_admin`): every role brought to what Admin's live grant names. */
export async function syncPeopleFromAdmin(
  opts: { managedBy?: "admin" | "pampas"; deps?: PeopleDeps } = {},
): Promise<PeopleFoldResult> {
  if ((opts.managedBy ?? peopleManagedBy()) !== "admin") return { changed: 0, refused: 0, reactivated: 0 };
  return foldPeopleFromAdmin(pampasPeoplePort(opts.deps));
}

/** How often the worker folds Admin's grants: Fennec's cadence. A sign-in folds its own role at once. */
export const PEOPLE_SYNC_MS = 5 * 60_000;

/**
 * Boot-enqueue guard (the `reminder.sweep` pattern): one live fold chain at a
 * time, and only while Admin manages people. Switching the key back to blank
 * stops the chain at its next run.
 */
export async function enqueuePeopleSyncOnBoot(dbx: DbOrTx = db, now = new Date()): Promise<void> {
  if (peopleManagedBy() !== "admin") return;
  await enqueueChainOnBoot(dbx, "people.sync_from_admin", `people.sync_from_admin:boot:${now.toISOString().slice(0, 16)}`);
}

/** The job: enqueue the successor, then fold. A fold that throws is retried by the outbox; the chain goes on either way. */
export async function runPeopleSync(jobId: string, now = new Date()): Promise<PeopleFoldResult> {
  if (peopleManagedBy() !== "admin") return { changed: 0, refused: 0, reactivated: 0 };
  await enqueueNextRun(db, "people.sync_from_admin", jobId, new Date(now.getTime() + PEOPLE_SYNC_MS));
  return syncPeopleFromAdmin({ managedBy: "admin" });
}
