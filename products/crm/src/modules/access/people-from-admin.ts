import {
  foldPeopleFromAdmin,
  foldSignInRole as foldSignInRoleWith,
  grantsToFold as kitGrantsToFold,
  grantsToReactivate as kitGrantsToReactivate,
  peopleChangeRefusal as kitPeopleChangeRefusal,
  type FoldMember,
  type PeopleFoldPort,
  type PeopleFoldResult,
  type Role,
} from "@codefox/shared/access";
import { centralDirectoryConfig, features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { AgentAdminError, MembershipError, listMembers, setMemberActive, setMemberRole, setMemberSeesTeam, type FennecMember } from "@/modules/auth/members";
import { liveGrants, removals } from "./feed";

// No `server-only` marker (see `./roster.ts`).

/**
 * With `PEOPLE_MANAGED_BY=admin`, every door to a people change here (the server actions and the MCP
 * tools) refuses with the sentence below.
 */

/** Why a people change is refused while Admin manages people, or null when Fennec does. */
export function peopleChangeRefusal(): string | null {
  const directory = centralDirectoryConfig();
  // The boot refuses `admin` without Admin's origin, so the directory is there; the check keeps the type honest.
  if (!features.peopleFromAdmin() || !directory) return null;
  return kitPeopleChangeRefusal(directory.adminUrl);
}

/**
 * Admin's `manager` is Fennec's member who sees the team. An admin sees the team whatever the column says,
 * so `seesTeam` is left absent. Null for any other word: an unknown word changes nobody.
 */
export function membershipFromGrant(word: string | null | undefined): { role: Role; seesTeam?: boolean } | null {
  switch (word) {
    case "admin":
      return { role: "admin" };
    case "manager":
      return { role: "member", seesTeam: true };
    case "member":
      return { role: "member", seesTeam: false };
    default:
      return null;
  }
}

type Membership = NonNullable<ReturnType<typeof membershipFromGrant>>;

/**
 * Nobody without a live grant is changed: the feed says whether they are in, and an empty or stale fold
 * must not demote a team. Never the agent, whose role is fixed. Promotions first, so moving the admin
 * badge from one person to another is not refused as removing the last admin.
 */
export function grantsToFold(
  members: Pick<FennecMember, "id" | "kind" | "role" | "seesTeam">[],
  granted: Map<string, string>,
): { userId: string; to: Membership }[] {
  return kitGrantsToFold(members, granted, membershipFromGrant, sameMembership);
}

/** An admin's `seesTeam` is left as it is, so only a grant that names one can differ on it. */
function sameMembership(m: Pick<FennecMember, "role" | "seesTeam">, to: Membership): boolean {
  return to.role === m.role && (to.seesTeam === undefined || to.seesTeam === m.seesTeam);
}

/**
 * Uses the same services as the People page, so the last-admin rule and the audit events hold, with no
 * Fennec actor. A refusal is logged and skipped: the last active admin stays admin until Admin grants
 * somebody else first.
 */
function foldPort(db: DbOrTx): PeopleFoldPort<FennecMember, Membership> {
  return {
    listMembers: () => listMembers(db),
    liveGrants,
    mapGrant: membershipFromGrant,
    same: sameMembership,
    applyRole: async (userId, to) => {
      await setMemberRole(db, null, userId, to.role);
      if (to.seesTeam !== undefined) await setMemberSeesTeam(db, null, userId, to.seesTeam);
    },
    reactivate: (userId) => setMemberActive(db, null, userId, true),
    removals,
    // The People page's own switch: sessions ended, the last admin refused.
    deactivate: (userId) => setMemberActive(db, null, userId, false),
    isRefusal: (e) => e instanceof MembershipError || e instanceof AgentAdminError,
  };
}

export async function foldSignInRole(db: DbOrTx, userId: string, appRole: string): Promise<void> {
  if (!features.peopleFromAdmin()) return;
  await foldSignInRoleWith(foldPort(db), userId, appRole);
}

/**
 * Only a grant given after the deactivation re-enables somebody: an older one is the grant Fennec already
 * overruled. A revoked or expired grant is not live, so it is not here at all.
 */
export function grantsToReactivate(
  members: Pick<FennecMember, "id" | "kind" | "disabledAt">[],
  grants: Map<string, { role: string; grantedAt: string }>,
): string[] {
  // The kit's member type carries `role`; reactivation never reads it.
  return kitGrantsToReactivate(members as (Pick<FennecMember, "id" | "kind" | "disabledAt"> & FoldMember)[], grants, membershipFromGrant);
}

/** Nothing while Fennec manages people. Each change is audited "via codefox-admin". */
export async function syncRolesFromAdmin(db: DbOrTx): Promise<PeopleFoldResult> {
  if (!features.peopleFromAdmin()) return { changed: 0, refused: 0, reactivated: 0 };
  return foldPeopleFromAdmin(foldPort(db));
}
