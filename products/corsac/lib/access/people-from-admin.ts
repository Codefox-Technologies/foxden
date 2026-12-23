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
import { liveGrants, removals } from "./feed";

/**
 * With `PEOPLE_MANAGED_BY=admin` every door to people here (the page, the server actions, the MCP tools)
 * refuses. Every write goes through `setUserRole` / `setUserActive`, so the last-admin lock holds with Admin
 * as the author too.
 */

export function peopleFromAdmin(): boolean {
  return env().PEOPLE_MANAGED_BY === "admin";
}

/** Null when Corsac manages its own people. */
export function peopleChangeRefusalText(): string | null {
  const directory = centralDirectoryConfig();
  // The boot refuses `admin` without Admin's issuer and origin, so the directory is there.
  if (!peopleFromAdmin() || !directory) return null;
  return peopleChangeRefusal(directory.adminUrl);
}

type Target = { role: Role };

/** Refusals the role services throw on purpose: the fold logs and skips them, never a fault. */
function isRefusal(error: unknown): boolean {
  return error instanceof LastAdminError || error instanceof AgentAdminError || error instanceof UserNotFoundError;
}

function corsacFoldPort(db: DbOrTx): PeopleFoldPort<FoldMember, Target> {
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
    removals,
    // Suspended in Admin or without Corsac there: signed out, and no longer told of documents or sent webhooks.
    deactivate: async (userId) => {
      await setUserActive(db, userId, false);
    },
    isRefusal,
  };
}

export async function foldSignInRoleFromAdmin(db: DbOrTx, userId: string, appRole: string | null | undefined): Promise<void> {
  if (!peopleFromAdmin()) return;
  await foldSignInRole(corsacFoldPort(db), userId, appRole);
}

/**
 * A person switched off here comes back on only by a grant given since. Nothing happens while Corsac manages
 * people.
 */
export async function syncPeopleFromAdmin(db: DbOrTx): Promise<PeopleFoldResult> {
  if (!peopleFromAdmin()) return { changed: 0, refused: 0, reactivated: 0 };
  return foldPeopleFromAdmin(corsacFoldPort(db));
}
