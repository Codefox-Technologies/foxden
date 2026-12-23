import { sql } from "drizzle-orm";
import { foldPeopleFromAdmin, foldSignInRole, roleFromGrant, type Role } from "@codefox/shared/access";
import { loadSystemPrincipal, systemActor, type Actor } from "@/lib/access/actor";
import { liveGrants, removals } from "@/lib/access/feed";
import { codefoxAuthConfig, peopleAdminUrl } from "@/lib/config/env";
import { isDomainError } from "@/lib/core/errors";
import { one, rows, toDate, withCommandTx, type Tx } from "@/lib/db/tx";
import { lockMembership, setPrincipalActive, setPrincipalKind, setPrincipalRole } from "@/lib/principals/commands";

const lastAdmin = (error: unknown) => isDomainError(error) && error.details?.reason === "last_admin";

function roleWriter(tx: Tx, system: Actor) {
  return {
    mapGrant: roleFromGrant,
    applyRole: (principalId: string, { role }: { role: Role }) => setPrincipalRole(tx, system, { principalId, role }),
    isRefusal: lastAdmin,
  };
}

/**
 * Its sign-in created the account, or it was a member here before Admin made it a guest. A guest somebody
 * here added, whose address an Admin identity later matched, is neither: whoever holds that address never
 * becomes a member by it.
 */
async function madeByAdmin(tx: Tx, id: string, issuer: string): Promise<boolean> {
  return !!(await one(tx, sql`
    SELECT 1 FROM principal p WHERE p.id = ${id} AND (
      EXISTS (SELECT 1 FROM oidc_identity o WHERE o.principal_id = p.id AND o.issuer = ${issuer} AND o.created_at = p.created_at)
      OR EXISTS (SELECT 1 FROM security_event e WHERE e.subject_id = p.id AND e.kind = 'principal.role_changed' AND e.detail->>'to' = 'guest'))`));
}

/**
 * Their level is now what the grant names. The last manager stays one but is refused at the door: a
 * guest's grant never runs with a manager's access.
 */
export async function applySignInGrant(tx: Tx, id: string, word: string, issuer: string): Promise<boolean> {
  const p = await one<{ workspace_id: string; kind: string; role: string | null }>(tx, sql`
    SELECT workspace_id, kind, role FROM principal WHERE id = ${id} AND deactivated_at IS NULL`);
  if (!p || (p.kind !== "member" && p.kind !== "guest")) return false;
  if ((p.role ?? "guest") === word) return true;
  const system = systemActor(await loadSystemPrincipal(tx, p.workspace_id));
  const to = roleFromGrant(word)?.role;
  if (p.kind === "guest") {
    if (to && (await madeByAdmin(tx, id, issuer))) await setPrincipalKind(tx, system, { principalId: id, to });
    return true;
  }
  if (word === "guest") {
    try { await setPrincipalKind(tx, system, { principalId: id, to: "guest" }); } catch (e) { if (lastAdmin(e)) return false; throw e; }
    return true;
  }
  await foldSignInRole(roleWriter(tx, system), id, word);
  return true;
}

/**
 * Fetch before taking the workspace lock. In one transaction: guests made members, role transfers,
 * reactivations and the switching off of removed people, then members made guests.
 */
export async function syncPeopleFromAdmin() {
  if (!peopleAdminUrl()) return null;
  // Reads Admin now, so the grants are of the same read.
  const removed = await removals();
  const grants = await liveGrants();
  if (!grants.size && !removed?.size) return null;
  const issuer = codefoxAuthConfig()!.issuer;
  return withCommandTx(async (tx) => {
    const ws = await one<{ id: string }>(tx, sql`SELECT id FROM workspace ORDER BY created_at LIMIT 1`);
    if (!ws) return null;
    await lockMembership(tx, ws.id);
    const system = systemActor(await loadSystemPrincipal(tx, ws.id));
    const linked = (kind: "member" | "guest") => rows<{ id: string; deactivated_at: unknown }>(tx, sql`
      SELECT p.id, p.deactivated_at FROM principal p
      WHERE p.workspace_id = ${ws.id} AND p.kind = ${kind}
        AND EXISTS (SELECT 1 FROM oidc_identity o WHERE o.principal_id = p.id AND o.issuer = ${issuer})`);
    for (const { id } of await linked("guest")) {
      const to = roleFromGrant(grants.get(id)?.role)?.role;
      if (to && (await madeByAdmin(tx, id, issuer))) await setPrincipalKind(tx, system, { principalId: id, to });
    }
    const folded = await foldPeopleFromAdmin({
      ...roleWriter(tx, system),
      liveGrants: async () => grants,
      async listMembers() {
        // Historical authors and unlinked accounts have no issuer binding.
        const members = await rows<{ id: string; role: Role; deactivated_at: unknown }>(tx, sql`
          SELECT p.id, p.role, p.deactivated_at FROM principal p
          WHERE p.workspace_id = ${ws.id} AND p.kind = 'member'
            AND EXISTS (SELECT 1 FROM oidc_identity o WHERE o.principal_id = p.id AND o.issuer = ${issuer})`);
        return members.map((m) => ({ id: m.id, role: m.role, disabledAt: toDate(m.deactivated_at) }));
      },
      reactivate: (principalId) => setPrincipalActive(tx, system, { principalId, active: true }),
      removals: async () => removed,
      deactivate: (principalId) => setPrincipalActive(tx, system, { principalId, active: false }),
    });
    for (const p of await linked("member")) {
      const grant = grants.get(p.id);
      if (grant?.role !== "guest") continue;
      const off = toDate(p.deactivated_at);
      try {
        await setPrincipalKind(tx, system, { principalId: p.id, to: "guest" });
      } catch (e) {
        if (!lastAdmin(e)) throw e;
        console.warn(`[people] ${p.id} was made a guest in Foxden Admin and is still the last manager here`);
        continue;
      }
      if (off && Date.parse(grant.grantedAt) > off.getTime()) await setPrincipalActive(tx, system, { principalId: p.id, active: true });
    }
    return folded;
  });
}
