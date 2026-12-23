import { sql } from "drizzle-orm";
import { rows, type Tx } from "@/lib/db/tx";
import type { Id } from "@/lib/core/types";

/**
 * A team is named by id or by key, so both are looked for in the stored JSON. Callers show only boards the
 * reader can read; personal views are never looked at.
 */
export interface TeamRef { id: Id; key: string }
export interface AutomationUse { key: string; name: string }
export interface BoardUse { id: Id; key: string; name: string; via: string[] }

const byId = sql`'$.** ? (@ == $id)'::jsonpath`;
const byRole = sql`'$.** ? (@.by == "role" && @.role == $key)'::jsonpath`;
const byTeamStep = sql`'$.** ? (@.by == "team" && @.team == $key)'::jsonpath`;
const vars = (t: string) => sql`jsonb_build_object('id', ${sql.raw(t)}.id::text, 'key', ${sql.raw(t)}.key)`;
const teamList = (teams: TeamRef[]) => sql`ARRAY[${sql.join(teams.map((t) => sql`${t.id}`), sql`, `)}]::uuid[]`;

/**
 * An automation is named only when it acts on one of `readableBoards`; one acting only on boards the
 * reader can't read is counted, never named. Pass none to count every one.
 */
export async function automationsUsingTeams(
  tx: Tx, workspaceId: Id, teams: TeamRef[], readableBoards: readonly Id[] = [],
): Promise<Map<Id, { named: AutomationUse[]; unseen: number }>> {
  const out = new Map<Id, { named: AutomationUse[]; unseen: number }>(teams.map((t) => [t.id, { named: [], unseen: 0 }]));
  if (!teams.length) return out;
  const boards = sql`ARRAY[${sql.join(readableBoards.map((b) => sql`${b}`), sql`, `)}]::uuid[]`;
  const got = await rows<{ team_id: Id; key: string; name: string; seen: boolean }>(tx, sql`
    SELECT t.id AS team_id, a.key, a.name,
           ${readableBoards.length ? sql`EXISTS (SELECT 1 FROM automation_grant g WHERE g.automation_id = a.id AND g.scope AND g.board_id = ANY(${boards}))` : sql`false`} AS seen
    FROM team t
    JOIN automation a ON a.workspace_id = t.workspace_id AND a.archived_at IS NULL
    JOIN automation_version v ON v.automation_id = a.id AND v.version = a.current_version
    WHERE t.workspace_id = ${workspaceId} AND t.id = ANY(${teamList(teams)})
      AND (jsonb_path_exists(v.definition, ${byId}, ${vars("t")})
        OR jsonb_path_exists(v.definition, ${byRole}, ${vars("t")}))
    ORDER BY lower(a.name), a.key`);
  for (const g of got) {
    const u = out.get(g.team_id)!;
    if (g.seen) u.named.push({ key: g.key, name: g.name });
    else u.unseen++;
  }
  return out;
}

/** In words, by name. */
export async function boardsUsingTeams(tx: Tx, workspaceId: Id, teams: TeamRef[]): Promise<Map<Id, BoardUse[]>> {
  const out = new Map<Id, BoardUse[]>(teams.map((t) => [t.id, []]));
  if (!teams.length) return out;
  const live = sql`b.workspace_id = ${workspaceId} AND b.archived_at IS NULL`;
  const got = await rows<{ team_id: Id; id: Id; key: string; name: string; via: string }>(tx, sql`
    WITH t AS (SELECT id, key FROM team WHERE workspace_id = ${workspaceId} AND id = ANY(${teamList(teams)}))
    SELECT t.id AS team_id, b.id, b.key, b.name, 'view “' || bv.name || '”' AS via
      FROM t JOIN board_view bv ON bv.workspace_id = ${workspaceId} AND bv.owner_id IS NULL AND bv.archived_at IS NULL
             AND jsonb_path_exists(bv.definition, ${byId}, ${vars("t")})
      JOIN board b ON b.id = bv.board_id AND ${live}
    UNION ALL
    SELECT t.id, b.id, b.key, b.name, 'default of “' || f.name || '”'
      FROM t JOIN field f ON f.workspace_id = ${workspaceId} AND f.type = 'team' AND f.archived_at IS NULL AND f.dropped_at IS NULL
             AND f.default_value = to_jsonb(t.id::text)
      JOIN board b ON b.object_type_id = f.object_type_id AND ${live}
    UNION ALL
    SELECT t.id, b.id, b.key, b.name, 'automation “' || a.name || '”'
      FROM t JOIN automation a ON a.workspace_id = ${workspaceId} AND a.archived_at IS NULL
      JOIN automation_version v ON v.automation_id = a.id AND v.version = a.current_version
             AND (jsonb_path_exists(v.definition, ${byId}, ${vars("t")})
               OR jsonb_path_exists(v.definition, ${byRole}, ${vars("t")}))
      JOIN automation_grant g ON g.automation_id = a.id AND g.scope
      JOIN board b ON b.id = g.board_id AND ${live}
    UNION ALL
    SELECT t.id, b.id, b.key, b.name, 'approval policy “' || p.name || '”'
      FROM t JOIN approval_policy p ON p.workspace_id = ${workspaceId} AND p.archived_at IS NULL
      JOIN approval_policy_version pv ON pv.policy_id = p.id AND pv.version = p.current_version
             AND jsonb_path_exists(pv.definition, ${byTeamStep}, ${vars("t")})
      JOIN board b ON b.object_type_id = p.object_type_id AND ${live}
    UNION ALL
    SELECT t.id, b.id, b.key, b.name, 'SLA policy “' || s.name || '”'
      FROM t JOIN sla_policy s ON s.workspace_id = ${workspaceId} AND s.archived_at IS NULL
      JOIN sla_policy_version sv ON sv.policy_id = s.id AND sv.version = s.current_version
             AND jsonb_path_exists(sv.definition, ${byId}, ${vars("t")})
      JOIN board b ON b.object_type_id = s.object_type_id AND ${live}`);
  for (const g of got) {
    const list = out.get(g.team_id)!;
    const b = list.find((x) => x.id === g.id) ?? (list.push({ id: g.id, key: g.key, name: g.name, via: [] }), list[list.length - 1]!);
    if (!b.via.includes(g.via)) b.via.push(g.via);
  }
  for (const list of out.values()) list.sort((a, b) => a.name.localeCompare(b.name, "en-GB") || a.key.localeCompare(b.key));
  return out;
}
