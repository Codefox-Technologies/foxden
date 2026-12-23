import { sql, type SQL } from "drizzle-orm";
import { decodeCursor, encodeCursor } from "@codefox/shared/list/cursor.ts";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { DomainError, notFound } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, rows, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import { addTeamMember, archiveTeam, createTeam, removeTeamMember, renameTeam, restoreTeam } from "@/lib/principals/commands";
import { automationsUsingTeams, boardsUsingTeams, type AutomationUse, type BoardUse } from "./references";

/**
 * An admin sees and changes every team, archived ones too. Anyone else sees only the active teams they
 * belong to, read only, and every admin action answers not_found, as a team they aren't in does: a member
 * can't learn a team exists by asking about it.
 */
export const TEAM_STATUSES = ["active", "archived"] as const;
export type TeamStatus = (typeof TEAM_STATUSES)[number];
export interface TeamQuery { q?: string; status?: TeamStatus; cursor?: string | null; limit?: number }

export interface TeamMember { id: Id; name: string; email: string | null; kind: "member" | "guest" | "agent"; deactivated: boolean }
export interface TeamView {
  id: Id; key: string; name: string; archived: boolean;
  members: TeamMember[];
  /** Is the reader in it? */
  mine: boolean;
  /** An admin's view only. Automations acting only on boards they can't read are a count. */
  uses?: { automations: AutomationUse[]; unseenAutomations: number; boards: BoardUse[] };
}

export const TEAMS_PAGE_SIZE = 25;

export const isTeamAdmin = (a: Actor) => a.principal.kind === "member" && a.principal.role === "admin" && !a.principal.deactivatedAt;
/** Staff who may be in a team and see their own. */
const isStaff = (a: Actor) => ["member", "guest", "agent"].includes(a.principal.kind) && !a.principal.deactivatedAt;

/**
 * An admin in the app, recently signed in; for anyone else the action doesn't exist. A team is a read
 * grant (whoever an approval step asks reads the record), so putting someone in one is an access change.
 */
function gateWrite(actor: Actor): void {
  if (!isTeamAdmin(actor) || actor.channel !== "ui") throw notFound("team");
  if (!actor.recentAuth) throw new DomainError("reauth_required", "Please sign in again to confirm.");
}

const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

async function membersOf(tx: Tx, teamIds: Id[]): Promise<Map<Id, TeamMember[]>> {
  const out = new Map<Id, TeamMember[]>(teamIds.map((t) => [t, []]));
  if (!teamIds.length) return out;
  for (const m of await rows<{ team_id: Id; id: Id; name: string; email: string | null; kind: TeamMember["kind"]; deactivated_at: unknown }>(tx, sql`
    SELECT tm.team_id, p.id, p.name, p.email, p.kind, p.deactivated_at FROM team_member tm JOIN principal p ON p.id = tm.principal_id
    WHERE tm.team_id = ANY(ARRAY[${sql.join(teamIds.map((t) => sql`${t}`), sql`, `)}]::uuid[])
    ORDER BY (p.deactivated_at IS NOT NULL), lower(p.name), p.id`))
    out.get(m.team_id)!.push({ id: m.id, name: m.name, email: m.email, kind: m.kind, deactivated: m.deactivated_at !== null });
  return out;
}

async function present(tx: Tx, actor: Actor, raw: Array<{ id: Id; key: string; name: string; archived_at: unknown }>): Promise<TeamView[]> {
  const ids = raw.map((t) => t.id);
  const admin = isTeamAdmin(actor);
  const members = await membersOf(tx, ids);
  let uses: { autos: Map<Id, { named: AutomationUse[]; unseen: number }>; boards: Map<Id, BoardUse[]> } | null = null;
  if (admin && raw.length) {
    const refs = raw.map((t) => ({ id: t.id, key: t.key }));
    const ws = actor.principal.workspaceId;
    const scope = await loadAccessScope(tx, actor);
    const boards = await boardsUsingTeams(tx, ws, refs);
    // A private board stays its members'.
    for (const [k, list] of boards) boards.set(k, list.filter((b) => scope.grants.has(b.id)));
    uses = { autos: await automationsUsingTeams(tx, ws, refs, [...scope.grants.keys()]), boards };
  }
  return raw.map((t) => {
    const list = members.get(t.id) ?? [];
    const autos = uses?.autos.get(t.id);
    return {
      id: t.id, key: t.key, name: t.name, archived: t.archived_at !== null,
      // Addresses are an admin's: everyone else gets names only.
      members: admin ? list : list.map((m) => ({ ...m, email: null })),
      mine: list.some((m) => m.id === actor.principal.id),
      ...(uses ? { uses: { automations: autos?.named ?? [], unseenAutomations: autos?.unseen ?? 0, boards: uses.boards.get(t.id) ?? [] } } : {}),
    };
  });
}

/**
 * Keyset pages (lower(name), id). An admin: every team of `status` (active by default); anyone else: the
 * active teams they belong to.
 */
export async function listTeams(tx: Tx, actor: Actor, query: TeamQuery = {}): Promise<{ rows: TeamView[]; nextCursor: string | null }> {
  if (!isStaff(actor)) return { rows: [], nextCursor: null };
  const limit = Math.min(100, Math.max(1, Math.trunc(query.limit ?? TEAMS_PAGE_SIZE)));
  const cursor = decodeCursor(query.cursor ?? null);
  // A team page's position is its last team, by id, read back as (lower(name), id), so a rename between
  // pages moves only that team.
  if (cursor === "invalid" || (cursor && (cursor.k !== null || !isUuid(cursor.id)))) throw new DomainError("validation", "That page link is out of date. Start from the first page.");
  const admin = isTeamAdmin(actor);
  const conds: SQL[] = [sql`t.workspace_id = ${actor.principal.workspaceId}`];
  if (!admin) conds.push(sql`t.archived_at IS NULL`, sql`EXISTS (SELECT 1 FROM team_member m WHERE m.team_id = t.id AND m.principal_id = ${actor.principal.id})`);
  else conds.push(query.status === "archived" ? sql`t.archived_at IS NOT NULL` : sql`t.archived_at IS NULL`);
  const text = query.q?.trim();
  if (text) conds.push(sql`(t.name ILIKE ${like(text)} OR t.key ILIKE ${like(text)})`);
  if (cursor) conds.push(sql`(lower(t.name), t.id) > (SELECT lower(c.name), c.id FROM team c WHERE c.id = ${cursor.id}::uuid AND c.workspace_id = ${actor.principal.workspaceId})`);
  const raw = await rows<{ id: Id; key: string; name: string; archived_at: unknown }>(tx, sql`
    SELECT t.id, t.key, t.name, t.archived_at FROM team t
    WHERE ${sql.join(conds, sql` AND `)} ORDER BY lower(t.name), t.id LIMIT ${limit + 1}`);
  const page = raw.slice(0, limit);
  const last = page[page.length - 1];
  return { rows: await present(tx, actor, page), nextCursor: raw.length > limit && last ? encodeCursor({ k: null, id: last.id }) : null };
}

/** Anyone but an admin: only one they are in (active); otherwise not_found. */
export async function getTeam(tx: Tx, actor: Actor, teamId: string): Promise<TeamView> {
  if (!isStaff(actor) || !isUuid(teamId)) throw notFound("team");
  const t = await one<{ id: Id; key: string; name: string; archived_at: unknown }>(tx, sql`
    SELECT id, key, name, archived_at FROM team WHERE id = ${teamId} AND workspace_id = ${actor.principal.workspaceId}`);
  if (!t) throw notFound("team");
  const [view] = await present(tx, actor, [t]);
  if (!isTeamAdmin(actor) && (!view!.mine || view!.archived)) throw notFound("team");
  return view!;
}

/** Active members, guests and agents not in it, by name. */
export async function addableMembers(tx: Tx, actor: Actor, teamId: Id): Promise<TeamMember[]> {
  if (!isTeamAdmin(actor)) throw notFound("team");
  return (await rows<{ id: Id; name: string; email: string | null; kind: TeamMember["kind"] }>(tx, sql`
    SELECT p.id, p.name, p.email, p.kind FROM principal p
    WHERE p.workspace_id = ${actor.principal.workspaceId} AND p.kind IN ('member', 'guest', 'agent') AND p.deactivated_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM team_member m WHERE m.team_id = ${teamId} AND m.principal_id = p.id)
    ORDER BY lower(p.name), p.id LIMIT 500`)).map((p) => ({ ...p, deactivated: false }));
}

/** `_2`, `_3`… when taken: keys are never reused. */
export async function keyForTeam(tx: Tx, workspaceId: Id, name: string): Promise<string> {
  let base = name.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (!/^[a-z]/.test(base)) base = `team_${base}`.replace(/_+$/, "");
  base = base.slice(0, 56);
  const taken = new Set((await rows<{ key: string }>(tx, sql`SELECT key FROM team WHERE workspace_id = ${workspaceId} AND (key = ${base} OR key LIKE ${`${base}\\_%`})`)).map((r) => r.key));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}_${i}`)) return `${base}_${i}`;
}

export async function createTeamAsAdmin(tx: Tx, actor: Actor, input: { name: string; key?: string }): Promise<Id> {
  gateWrite(actor);
  const key = input.key?.trim() || (await keyForTeam(tx, actor.principal.workspaceId, input.name.trim() || "team"));
  return createTeam(tx, actor, { key, name: input.name });
}

/** Else not_found, like a missing one. */
async function adminTeam(tx: Tx, actor: Actor, teamId: string): Promise<Id> {
  gateWrite(actor);
  if (!isUuid(teamId) || !(await one(tx, sql`SELECT 1 FROM team WHERE id = ${teamId} AND workspace_id = ${actor.principal.workspaceId}`))) throw notFound("team");
  return teamId;
}

export async function renameTeamAsAdmin(tx: Tx, actor: Actor, input: { teamId: string; name: string }): Promise<void> {
  await renameTeam(tx, actor, { teamId: await adminTeam(tx, actor, input.teamId), name: input.name });
}

export async function archiveTeamAsAdmin(tx: Tx, actor: Actor, input: { teamId: string; acknowledge?: boolean }): Promise<void> {
  await archiveTeam(tx, actor, await adminTeam(tx, actor, input.teamId), { acknowledge: input.acknowledge });
}

export async function restoreTeamAsAdmin(tx: Tx, actor: Actor, input: { teamId: string }): Promise<void> {
  await restoreTeam(tx, actor, await adminTeam(tx, actor, input.teamId));
}

export async function addTeamMemberAsAdmin(tx: Tx, actor: Actor, input: { teamId: string; principalId: string }): Promise<boolean> {
  return addTeamMember(tx, actor, { teamId: await adminTeam(tx, actor, input.teamId), principalId: input.principalId });
}

export async function removeTeamMemberAsAdmin(tx: Tx, actor: Actor, input: { teamId: string; principalId: string }): Promise<boolean> {
  return removeTeamMember(tx, actor, { teamId: await adminTeam(tx, actor, input.teamId), principalId: input.principalId });
}
