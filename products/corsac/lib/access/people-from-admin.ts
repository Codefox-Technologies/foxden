import {
  AgentAdminError,
  foldPeopleFromAdmin,
  foldSignInRole,
  LastAdminError,
  peopleChangeRefusal,
  roleFromGrant,
  type FoldMember,
  type PeopleFoldPort,
  type PeopleFoldResult,
  type Role,
} from "@codefox/shared/access";
import { setUserActive, setUserRole, UserNotFoundError } from "@/lib/auth/roles";
import { centralDirectoryConfig, env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { liveGrants } from "./feed";

/**
 * People managed in Codefox Admin (`PEOPLE_MANAGED_BY=admin`), Fennec's
 * FNC-497 on the shared kit (`@codefox/shared/access`, `people-master.ts`).
 *
 * Admin invites, sets each person's Corsac role and switches them back on;
 * Settings → People shows the roster and none of its own controls, and every
 * door to them (the server actions and the MCP tools) refuses with the
 * sentence below. Unset, nothing here says anything and Corsac manages its
 * people as it always has.
 *
 * Every write goes through `setUserRole` / `setUserActive`, the same services
 * the People page uses, so the last-admin lock holds with Admin (no Corsac
 * actor) as the author.
 */

/** Admin is the master for people on this box. */
export function peopleFromAdmin(): boolean {
  return env().PEOPLE_MANAGED_BY === "admin";
}

/** Why a people change is refused while Admin manages people, or null when Corsac does. */
export function peopleChangeRefusalText(): string | null {
  const directory = centralDirectoryConfig();
  // The boot refuses `admin` without Admin's issuer and origin, so the directory is there; the check keeps the type honest.
  if (!peopleFromAdmin() || !directory) return null;
  return peopleChangeRefusal(directory.adminUrl);
}

type Target = { role: Role };

/** The refusals the role services throw on purpose: logged and skipped by the fold, never a fault. */
function isRefusal(error: unknown): boolean {
  return error instanceof LastAdminError || error instanceof AgentAdminError || error instanceof UserNotFoundError;
}

/** The fold's write side over Corsac's own `users` table and role services. */
export function corsacFoldPort(db: DbOrTx): PeopleFoldPort<FoldMember, Target> {
  return {
    listMembers: async () =>
      (
        await db
          .select({ id: users.id, kind: users.kind, role: users.role, disabledAt: users.deactivatedAt })
          .from(users)
      ),
    liveGrants,
    mapGrant: roleFromGrant,
    applyRole: async (userId, to) => {
      await setUserRole(db, userId, to.role);
    },
    reactivate: async (userId) => {
      await setUserActive(db, userId, true);
    },
    isRefusal,
  };
}

/** At a Codefox sign-in while Admin manages people: the assertion's `app_role` becomes the person's row. */
export async function foldSignInRoleFromAdmin(db: DbOrTx, userId: string, appRole: string | null | undefined): Promise<void> {
  if (!peopleFromAdmin()) return;
  await foldSignInRole(corsacFoldPort(db), userId, appRole);
}

/**
 * The worker's fold (`people.sync_from_admin`): every person's row brought to
 * the role Admin's live grant names, and a person Corsac deactivated switched
 * back on by a grant given since. Nothing while Corsac manages people.
 */
export async function syncPeopleFromAdmin(db: DbOrTx): Promise<PeopleFoldResult> {
  if (!peopleFromAdmin()) return { changed: 0, refused: 0, reactivated: 0 };
  return foldPeopleFromAdmin(corsacFoldPort(db));
}
