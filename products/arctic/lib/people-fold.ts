import "server-only";
import { runEvery } from "@codefox/shared/jobs/every.ts";
import {
  foldPeopleFromAdmin,
  foldSignInRole,
  roleFromGrant,
  type FoldMember,
  type PeopleFoldPort,
  type PeopleFoldResult,
  type Role,
} from "@codefox/shared/access";
import { liveGrants, removals } from "./access";
import { getDb } from "./db";
import { MembershipError, setMemberActive, setMemberRole } from "./members";
import { peopleManagedBy } from "./people-from-admin";

/**
 * Every write goes through `setMemberRole` and `setMemberActive`, so the org's lock and the last-admin rule
 * hold for Admin as for a person: promotions first, and a demotion that would leave no active admin is
 * refused, logged and skipped. An unknown grant word changes nobody. An agent is never touched.
 */

interface ArcticFoldMember extends FoldMember {
  orgId: string;
}

async function orgOf(userId: string): Promise<string> {
  const [row] = await getDb()!<{ org_id: string }[]>`select org_id from users where id = ${userId} limit 1`;
  if (!row) throw new MembershipError("not-found");
  return row.org_id;
}

const arcticPeopleFoldPort: PeopleFoldPort<ArcticFoldMember, { role: Role }> = {
  async listMembers() {
    const db = getDb();
    if (!db) return [];
    const rows = await db<{ id: string; org_id: string; kind: string; role: string; deactivated_at: string | null }[]>`
      select id, org_id, kind, role, deactivated_at from users`;
    return rows.map((r) => ({
      id: r.id,
      orgId: r.org_id,
      kind: r.kind,
      // Free text: anything not exactly admin is a member.
      role: r.role === "admin" ? "admin" : "member",
      disabledAt: r.deactivated_at ? new Date(r.deactivated_at) : null,
    }));
  },
  liveGrants,
  mapGrant: (word) => roleFromGrant(word),
  async applyRole(userId, to) {
    await setMemberRole(await orgOf(userId), userId, to.role);
  },
  async reactivate(userId) {
    await setMemberActive(await orgOf(userId), userId, true);
  },
  removals,
  // Their booking links close and their recap mails stop with the row.
  async deactivate(userId) {
    await setMemberActive(await orgOf(userId), userId, false);
  },
  isRefusal: (e) => e instanceof MembershipError,
};

/** Does nothing while Arctic manages its own people. */
export async function syncPeopleFromAdmin(): Promise<PeopleFoldResult> {
  if (peopleManagedBy() !== "admin" || !getDb()) return { changed: 0, refused: 0, reactivated: 0 };
  return foldPeopleFromAdmin(arcticPeopleFoldPort);
}

/** Returns the role now on the row, or null when nothing was applied. */
export async function foldSignInRoleFromAdmin(userId: string, appRole: string | null | undefined): Promise<Role | null> {
  if (peopleManagedBy() !== "admin" || !getDb()) return null;
  const applied = await foldSignInRole(arcticPeopleFoldPort, userId, appRole);
  return applied ? roleFromGrant(appRole)!.role : null;
}

const FIRST_RUN_MS = 30_000;
const EVERY_MS = 5 * 60_000;

let started = false;

/**
 * Each tick reads the switch again. Single-flight; two processes are safe, because every write takes the org's
 * lock.
 */
export function startPeopleFoldLoop(): void {
  if (started) return;
  started = true;
  const loop = runEvery(
    async () => {
      const result = await syncPeopleFromAdmin();
      if (result.changed || result.refused || result.reactivated || result.deactivated || result.kept?.length) {
        console.info(
          `[people] folded Codefox Admin's grants: ${result.changed} role(s) changed, ${result.refused} refused, ${result.reactivated} reactivated, ${result.deactivated ?? 0} switched off, ${result.kept?.length ?? 0} kept on as the last admin`,
        );
      }
    },
    {
      everyMs: EVERY_MS,
      unref: true,
      onError: (e) => console.warn("[people] fold from Codefox Admin failed:", e instanceof Error ? e.message : e),
    },
  );
  setTimeout(() => void loop.runNow(), FIRST_RUN_MS).unref();
}
