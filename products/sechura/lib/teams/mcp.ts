import { z } from "zod/v4";
import type { Actor } from "@/lib/access/actor";
import { ApiError } from "@/lib/api/errors";
import { apiRead } from "@/lib/api/operations";
import { issuesText } from "@/lib/api/schemas";
import { tool, type WorkToolset } from "@/lib/mcp/define";
import { listTeams, TEAM_STATUSES } from "./service";

/**
 * An admin's credential lists every team; anyone else's the active teams they are in. Changing teams stays
 * on the page.
 */
export const ListTeamsInput = z.object({
  search: z.string().max(200).optional().describe("Part of a team's name or key."),
  status: z.enum(TEAM_STATUSES).optional().describe("Admins: active (default) or archived teams."),
  limit: z.number().int().min(1).max(100).optional().describe("Maximum number of teams to return."),
  cursor: z.string().max(2000).optional().describe("nextCursor from the previous page."),
}).strict();

export async function listTeamsOp(actor: Actor, raw: unknown) {
  const r = ListTeamsInput.safeParse(raw ?? {});
  if (!r.success) throw new ApiError(422, "validation", issuesText(r.error));
  return apiRead(async (tx) => {
    const page = await listTeams(tx, actor, { q: r.data.search, status: r.data.status, limit: r.data.limit, cursor: r.data.cursor ?? null });
    return {
      teams: page.rows.map((t) => ({
        key: t.key, name: t.name, archived: t.archived, youAreIn: t.mine,
        members: t.members.map((m) => ({ id: m.id, name: m.name, kind: m.kind, active: !m.deactivated })),
        ...(t.uses ? { usedBy: {
          automations: t.uses.automations,
          // Counted, never named.
          automationsOnBoardsYouCantSee: t.uses.unseenAutomations,
          boards: t.uses.boards.map(({ key, name, via }) => ({ key, name, via })),
        } } : {}),
      })),
      nextCursor: page.nextCursor,
    };
  });
}

export const TEAM_TOOLS: WorkToolset = [
  tool({
    name: "list_teams", title: "List teams", scope: "read",
    description: "Teams (the groups work is routed to: automations assign and notify them, approval steps name them). " +
      "A manager sees every team with its members and what uses it; anyone else sees the teams they are in.",
  }, ListTeamsInput, listTeamsOp),
];
