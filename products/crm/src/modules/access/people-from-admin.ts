import {
  foldPeopleFromAdmin,
  foldSignInRole as foldSignInRoleWith,
  grantsToFold as kitGrantsToFold,
  grantsToReactivate as kitGrantsToReactivate,
  peopleChangeRefusal as kitPeopleChangeRefusal,
  type FoldMember,
  type PeopleFoldPort,
  type Role,
} from "@codefox/shared/access";
import { centralDirectoryConfig, features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { AgentAdminError, MembershipError, listMembers, setMemberActive, setMemberRole, setMemberSeesTeam, type FennecMember } from "@/modules/auth/members";
import { liveGrants } from "./feed";

// Shared by the Next.js app, the worker and the standalone MCP process: no
// `server-only` marker (see `./roster.ts`).

/**
 * People managed in Codefox Admin (`PEOPLE_MANAGED_BY=admin`, FNC-497).
 *
 * Admin invites, sets each person's Fennec role and removes access; Fennec's
 * People page shows the roster and offers none of its own controls, and every
 * door to them — the server actions and the MCP tools — refuses with the
 * sentence below. Unset, nothing here says anything and Fennec manages its
 * people as it always has.
 */

/** Why a people change is refused while Admin manages people, or null when Fennec does. */
export function peopleChangeRefusal(): string | null {
  const directory = centralDirectoryConfig();
  // The boot refuses `admin` without Admin's origin, so the directory is there; the check keeps the type honest.
  if (!features.peopleFromAdmin() || !directory) return null;
  return kitPeopleChangeRefusal(directory.adminUrl);
}

/**
 * What a Fennec grant's role word means here. Admin's words are `admin`,
 * `manager` and `member`; a manager is Fennec's member who sees the team
 * (`users.sees_team`, PLAT-07). An admin sees the team whatever the column
 * says, so it is left as it is (`seesTeam` absent). Null for any other word:
 * an unknown word changes nobody.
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
 * Who the fold changes, and to what (pure): a person Admin grants a role whose
 * meaning differs from their row. Nobody Admin has no live grant for — the
 * feed says whether they are in, and an empty or stale fold must not demote
 * a team. Never the agent, whose role is fixed (`AgentAdminError`). Promotions
 * first, so Admin moving the admin badge from one person to another is not
 * refused as removing the last admin.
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
 * The write side the shared fold borrows: one person's row made to say what
 * Admin granted, through the same services the People page used, so the
 * last-admin rule and the audit events hold, with Admin (no Fennec actor) as
 * the author. A refusal (`MembershipError`, `AgentAdminError`) is logged and
 * skipped by the kit: the last active admin stays admin until Admin grants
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
    isRefusal: (e) => e instanceof MembershipError || e instanceof AgentAdminError,
  };
}

/** At a Codefox sign-in while Admin manages people: the assertion's `app_role` becomes the person's row. */
export async function foldSignInRole(db: DbOrTx, userId: string, appRole: string): Promise<void> {
  if (!features.peopleFromAdmin()) return;
  await foldSignInRoleWith(foldPort(db), userId, appRole);
}

/**
 * Who Admin switches back on (pure): a person Fennec deactivated who holds a
 * live Fennec grant given AFTER that deactivation, in a word Fennec has a
 * meaning for. A grant older than the deactivation is the one Fennec already
 * overruled, so it re-enables nobody; and a revoked or expired grant is not
 * live, so it is not here at all. Admin taking access away never switches an
 * account off from here: that is the access feed's enforcement, at sign-in and
 * on every request (`decideAccess`), which leaves the row as it is.
 */
export function grantsToReactivate(
  members: Pick<FennecMember, "id" | "kind" | "disabledAt">[],
  grants: Map<string, { role: string; grantedAt: string }>,
): string[] {
  // The kit's member type carries `role` for the fold; reactivation never reads it.
  return kitGrantsToReactivate(members as (Pick<FennecMember, "id" | "kind" | "disabledAt"> & FoldMember)[], grants, membershipFromGrant);
}

/**
 * The worker's fold (`people.sync_from_admin`): every person's row brought to
 * the role Admin's live grant names, and a person Fennec deactivated switched
 * back on by a grant given since (audited "via codefox-admin"). Nothing while
 * Fennec manages people.
 */
export async function syncRolesFromAdmin(db: DbOrTx): Promise<{ changed: number; refused: number; reactivated: number }> {
  if (!features.peopleFromAdmin()) return { changed: 0, refused: 0, reactivated: 0 };
  return foldPeopleFromAdmin(foldPort(db));
}
