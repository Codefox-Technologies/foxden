import {
  DIRECTORY_COPY,
  foldPeopleFromAdmin,
  foldSignInRole,
  peopleChangeRefusal,
  roleFromGrant,
  type FoldMember,
  type PeopleFoldPort,
  type PeopleFoldResult,
  type Role,
} from "@codefox/shared/access";
import { liveGrants, removals } from "@/lib/access/feed";
import { centralDirectoryConfig, env, type Env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { deactivateFromAdmin, MembershipRefusal, reactivateFromAdmin, setRoleFromAdmin } from "./people";

/**
 * People managed in Foxden Admin (`PEOPLE_MANAGED_BY=admin`), Library's half of
 * `@codefox/shared/access`'s people master. Admin invites, sets each person's Library role and switches
 * them back on; Settings > People shows the roster with none of its controls, and every door to them
 * refuses with Admin's sentence. A person Admin suspends or takes Library from is refused at the door by
 * the feed (`decideAccess`) and switched off here by the fold. Per-space rights (read, edit, manage) stay Library's either way.
 * Unset, nothing here says anything and Library manages its people as it always has.
 */

function peopleFromAdmin(e: Pick<Env, "PEOPLE_MANAGED_BY"> = env()): boolean {
  return e.PEOPLE_MANAGED_BY === "admin";
}

/** Admin's People page while it manages people, or null. Boot refuses `admin` without Admin, so it is there. */
export function adminPeopleUrl(e: Env = env()): string | null {
  return peopleFromAdmin(e) ? (centralDirectoryConfig(e)?.adminUrl ?? null) : null;
}

/** Why a people change is refused while Admin manages people, or null while Library does. */
export function peopleRefusal(e: Env = env()): string | null {
  const url = adminPeopleUrl(e);
  return url ? peopleChangeRefusal(url) : null;
}

/** Throws the refusal while Admin manages people: the first line of every local people door. */
export function assertPeopleLocal(): void {
  const refused = peopleRefusal();
  if (refused) throw new Error(refused);
}

/**
 * The first lines of a door that brings someone new in (Settings, People's Add person and Add agent): refused while
 * Admin manages people, and while a central directory invites them. Shared by the screen's actions and their MCP tools.
 */
export function assertPeopleAddedHere(): void {
  assertPeopleLocal();
  const directory = centralDirectoryConfig();
  if (directory) throw new Error(DIRECTORY_COPY.refusal(directory));
}

type Target = { role: Role };

function port(db: DbOrTx): PeopleFoldPort<FoldMember, Target> {
  return {
    listMembers: () => db.select({ id: users.id, kind: users.kind, role: users.role, disabledAt: users.deactivatedAt }).from(users),
    liveGrants,
    mapGrant: roleFromGrant,
    applyRole: (userId, to) => setRoleFromAdmin(db, userId, to.role),
    reactivate: (userId) => reactivateFromAdmin(db, userId),
    removals,
    deactivate: (userId) => deactivateFromAdmin(db, userId),
    isRefusal: (e) => e instanceof MembershipRefusal,
  };
}

/** At a Codefox sign-in while Admin manages people: the assertion's `app_role` becomes the person's row. */
export async function foldSignIn(db: DbOrTx, userId: string, appRole: string | null | undefined): Promise<void> {
  if (!peopleFromAdmin()) return;
  await foldSignInRole(port(db), userId, appRole);
}

/** The delivery lane's fold: every person's row brought to the role Admin's live grant names. Nothing while Library manages people. */
export async function syncPeopleFromAdmin(db: DbOrTx): Promise<PeopleFoldResult> {
  if (!peopleFromAdmin()) return { changed: 0, refused: 0, reactivated: 0 };
  return foldPeopleFromAdmin(port(db));
}
