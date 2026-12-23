import {
  foldPeopleFromAdmin,
  foldSignInRole,
  peopleChangeRefusal,
  type PeopleFoldPort,
  type PeopleFoldResult,
  type Role,
} from "@codefox/shared/access";
import { liveGrants, removals } from "@/lib/access/feed";
import { storedRole, type ProductRole } from "@/lib/auth/roles";
import { peopleAdminUrl } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { patchUser } from "./users";

/**
 * People managed in Foxden Admin (`PEOPLE_MANAGED_BY=admin`): every door to Cape's own controls refuses. Every write goes through
 * `patchUser`, so the advisory lock, the last-admin rule and the access-log row all hold. Shared by the app and the engine, so no
 * `server-only` marker.
 */

export interface CapeTarget { role: Role; teamLead: boolean; product: ProductRole }

/**
 * `lead` is a member with `team_lead`, so a lead Admin grants `member` becomes an agent. Null for any other word: an unknown word
 * changes nobody.
 */
export function capeRoleFromGrant(word: string | null | undefined): CapeTarget | null {
  const product: ProductRole | null = word === "admin" ? "admin" : word === "lead" ? "lead" : word === "member" ? "agent" : null;
  return product ? { ...storedRole(product), product } : null;
}

class PeopleFoldRefusal extends Error {}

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
  removals,
  // A person Admin suspended or took Cape from: signed out everywhere, so their softphone gets no token and no call.
  async deactivate(userId) {
    const result = await patchUser(author, userId, { active: false });
    if (result.status !== "ok") throw new PeopleFoldRefusal(result.status);
  },
  isRefusal: (e) => e instanceof PeopleFoldRefusal,
};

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
