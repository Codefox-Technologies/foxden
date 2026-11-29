import "server-only";
import {
  foldPeopleFromAdmin,
  foldSignInRole,
  roleFromGrant,
  type FoldMember,
  type PeopleFoldPort,
  type PeopleFoldResult,
  type Role,
} from "@codefox/shared/access";
import { liveGrants } from "./access";
import { getDb } from "./db";
import { MembershipError, setMemberActive, setMemberRole } from "./members";
import { peopleManagedBy } from "./people-from-admin";

/**
 * The write side Arctic lends the shared people fold while Codefox Admin
 * manages people (`PEOPLE_MANAGED_BY=admin`, `lib/people-from-admin.ts`).
 *
 * Every write goes through `setMemberRole` / `setMemberActive` in
 * `./members`, the same setters the People page uses, so the per-org advisory
 * lock and the last-admin rule hold for Admin exactly as for a person: Admin
 * moving the admin badge is applied promotion first, and a demotion that would
 * leave an org with no active admin is refused, logged and skipped. Arctic's
 * grant words are the suite's `admin | member` (`APP_ROLE_VOCABULARY.recall`),
 * so `roleFromGrant` is the whole mapping; any other word changes nobody.
 * An agent (`users.kind = 'agent'`) is never touched.
 *
 * Arctic is multi-org on one box and `liveGrants()` is keyed by user id, so
 * the fold reads every org's people at once and each write finds its org from
 * the user's row.
 */

interface ArcticFoldMember extends FoldMember {
  orgId: string;
}

async function orgOf(userId: string): Promise<string> {
  const [row] = await getDb()!<{ org_id: string }[]>`select org_id from users where id = ${userId} limit 1`;
  if (!row) throw new MembershipError("not-found");
  return row.org_id;
}

export const arcticPeopleFoldPort: PeopleFoldPort<ArcticFoldMember, { role: Role }> = {
  async listMembers() {
    const db = getDb();
    if (!db) return [];
    const rows = await db<{ id: string; org_id: string; kind: string; role: string; deactivated_at: string | null }[]>`
      select id, org_id, kind, role, deactivated_at from users`;
    return rows.map((r) => ({
      id: r.id,
      orgId: r.org_id,
      kind: r.kind,
      // The column is free text; read it as `lib/members.ts` does (anything not exactly admin is a member).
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
  isRefusal: (e) => e instanceof MembershipError,
};

/**
 * One pass of the fold: reactivations, then every role brought to Admin's
 * live grant. Nothing while Arctic manages its own people, or with no
 * database to write to.
 */
export async function syncPeopleFromAdmin(): Promise<PeopleFoldResult> {
  if (peopleManagedBy() !== "admin" || !getDb()) return { changed: 0, refused: 0, reactivated: 0 };
  return foldPeopleFromAdmin(arcticPeopleFoldPort);
}

/**
 * At a Codefox Admin sign-in while Admin manages people: the assertion's
 * `app_role` becomes the person's row. Returns the role now on the row when
 * it was applied, else null (Arctic manages people, an unknown word, or a
 * refusal such as the last admin). Never called for Foxden Cloud's issuer:
 * `peopleManagedBy` is `arctic` there.
 */
export async function foldSignInRoleFromAdmin(userId: string, appRole: string | null | undefined): Promise<Role | null> {
  if (peopleManagedBy() !== "admin" || !getDb()) return null;
  const applied = await foldSignInRole(arcticPeopleFoldPort, userId, appRole);
  return applied ? roleFromGrant(appRole)!.role : null;
}

const FIRST_RUN_MS = 30_000;
/** The same cadence as Fennec's `people.sync_from_admin`. */
const EVERY_MS = 5 * 60_000;

let started = false;
let running = false;

/**
 * Started once from instrumentation.ts, like the other in-process loops
 * (`lib/crm-outbox.ts`, `lib/recording-sweep.ts`): Arctic has no job queue,
 * and a cron route would add a schedule nobody runs on a self-hosted box.
 * Each tick re-reads the switch; a refused `admin` is named once, at boot, by
 * `collectConfigIssues`, and folds nothing. Single-flight per process; two
 * processes are safe anyway, since every write takes the org's lock.
 */
export function startPeopleFoldLoop(): void {
  if (started) return;
  started = true;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const result = await syncPeopleFromAdmin();
      if (result.changed || result.refused || result.reactivated) {
        console.info(
          `[people] folded Codefox Admin's grants: ${result.changed} role(s) changed, ${result.refused} refused, ${result.reactivated} reactivated`,
        );
      }
    } catch (e) {
      console.warn("[people] fold from Codefox Admin failed:", e instanceof Error ? e.message : e);
    } finally {
      running = false;
    }
  };
  setTimeout(() => void tick(), FIRST_RUN_MS).unref();
  setInterval(() => void tick(), EVERY_MS).unref();
}
