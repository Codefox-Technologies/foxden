import {
  foldPeopleFromAdmin,
  foldSignInRole,
  peopleChangeRefusal,
  type PeopleFoldPort,
  type PeopleFoldResult,
  type Role,
} from "@codefox/shared/access";
import { liveGrants } from "@/lib/access/feed";
import { storedRole, type ProductRole } from "@/lib/auth/roles";
import { peopleAdminUrl } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { patchUser } from "./users";

/**
 * People managed in Codefox Admin (`PEOPLE_MANAGED_BY=admin`), Cape's half of `@codefox/shared/access` people-master.
 *
 * Admin invites, sets each person's Cape role and removes access. Settings → People shows the roster and offers none of
 * its own controls, and every door to them (the invite, new-link and role/active routes, and so the MCP tools that
 * run those routes) refuses with the shared sentence. Unset (or `cape`), nothing here says anything and Cape manages
 * its people as it always has.
 *
 * Every write goes through `patchUser`, the service Settings → People uses, so the advisory lock, the last-admin rule and
 * the `admin.user.update` access-log row all hold, with Codefox Admin (0087) as the author. Shared by the Next.js app
 * (sign-in, the routes) and the engine (the periodic fold), so no `server-only` marker.
 */

/** A grant's meaning here: the suite role stored in `users.role`, the lead flag, and the product word `patchUser` takes. */
export interface CapeTarget { role: Role; teamLead: boolean; product: ProductRole }

/**
 * What a Cape grant's word means here. Admin's Cape vocabulary is `admin | lead | member`
 * (`APP_ROLE_VOCABULARY.cape`): `admin` is a Cape admin, `lead` a team lead (a member with `team_lead`, the level
 * Admin shows as "Team lead") and `member` an agent, so a lead Admin grants `member` becomes an agent.
 * Null for any other word: an unknown word changes nobody.
 */
export function capeRoleFromGrant(word: string | null | undefined): CapeTarget | null {
  const product: ProductRole | null = word === "admin" ? "admin" : word === "lead" ? "lead" : word === "member" ? "agent" : null;
  return product ? { ...storedRole(product), product } : null;
}

/** `patchUser` said no (the last admin; a row gone): the fold logs it and keeps the row. */
export class PeopleFoldRefusal extends Error {}

interface CapeMember { id: string; role: Role; teamLead: boolean; disabledAt: Date | null }

const author = { via: "codefox-admin" } as const;

export const capePeoplePort: PeopleFoldPort<CapeMember, CapeTarget> = {
  async listMembers() {
    const rows = await db.select({ id: users.id, role: users.role, teamLead: users.teamLead, disabledAt: users.deactivatedAt }).from(users);
    return rows;
  },
  liveGrants,
  mapGrant: capeRoleFromGrant,
  same: (m, to) => m.role === to.role && m.teamLead === to.teamLead,
  async applyRole(userId, to) {
    const result = await patchUser(author, userId, { role: to.product });
    if (result.status !== "ok") throw new PeopleFoldRefusal(result.status);
  },
  async reactivate(userId) {
    const result = await patchUser(author, userId, { active: true });
    if (result.status !== "ok") throw new Error(`people_reactivate_${result.status}`);
  },
  isRefusal: (e) => e instanceof PeopleFoldRefusal,
};

/** At a Codefox sign-in while Admin manages people: the assertion's `app_role` becomes the person's row. */
export async function foldCodefoxSignIn(userId: string, appRole: string | null | undefined, port = capePeoplePort): Promise<void> {
  if (!peopleAdminUrl()) return;
  await foldSignInRole(port, userId, appRole);
}

/** The engine's periodic fold: every role brought to Admin's live grant, and reactivations. Null while Cape manages people. */
export async function syncPeopleFromAdmin(port = capePeoplePort): Promise<PeopleFoldResult | null> {
  if (!peopleAdminUrl()) return null;
  return foldPeopleFromAdmin(port);
}

/** A local people door's answer while Admin manages people (409 with the sentence that names Admin), or null to proceed. */
export function peopleDoorRefusal(): Response | null {
  const url = peopleAdminUrl();
  // Built here rather than with `./http`'s `json`, which reaches the console session code the engine does not load.
  return url ? Response.json({ code: "people_managed_in_admin", message: peopleChangeRefusal(url) },
    { status: 409, headers: { "cache-control": "no-store" } }) : null;
}
