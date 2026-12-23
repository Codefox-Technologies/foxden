import type { ToolServer as McpServer } from "../registry";
import { z } from "zod/v3";
import { jsonContent } from "../tool-kit";

/**
 * Every one is registered only for a manager's key and refused by the binding too. The People tools
 * refuse, with the page's sentence, while Admin manages the people.
 */
export interface TeamLayer {
  inviteMember(input: { email: string; role?: "admin" | "member" }): Promise<unknown>;
  setUserRole(input: { userId: string; role: "admin" | "member" }): Promise<unknown>;
  setUserSeesTeam(input: { userId: string; seesTeam: boolean }): Promise<unknown>;
}

const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const userId = z.string().min(1).describe("The person's user id (usr_…), from list_users");
const ROLE = z.enum(["admin", "member"]).describe('"admin": can manage Fennec (a manager); "member": can use it');

export function registerTeamTools(server: McpServer, layer: TeamLayer, isAdmin: boolean): void {
  if (!isAdmin) return;

  server.registerTool(
    "invite_member",
    {
      title: "Invite a colleague",
      annotations: { ...write, idempotentHint: false },
      description:
        "Create an invitation for a colleague to join Fennec, by email, as Settings, People's Invite form does " +
        "(managers only): role says whether they can manage Fennec or use it (use it, unless you say otherwise). " +
        "Returns the sign-in page to pass on, where they must use " +
        "the address they were invited at; nothing is emailed. Where this server signs people in with a password, the " +
        "invitation is a one-time link (a credential, never returned here), so the call is refused and a person invites them " +
        "from Settings, People, which shows the link. Refused for an address that already has an account, and while Foxden " +
        "Admin manages the people. " +
        "list_pending_invites lists the open ones; revoke_invite takes one back.",
      inputSchema: {
        email: z.string().min(3).max(320).describe("The colleague's email address"),
        role: ROLE.optional(),
      },
    },
    async (args) => jsonContent(await layer.inviteMember(args)),
  );

  server.registerTool(
    "update_user",
    {
      title: "Change what a person can do and see",
      annotations: write,
      description:
        "Change whether a person can manage Fennec or use it (role), and whether a member sees the team's records and numbers " +
        "(seesTeam; someone who can manage Fennec sees the team already), as Settings, People does (managers only). The last person " +
        "who can manage it cannot be moved down, an agent can never manage it, and both are refused while Foxden Admin manages the " +
        "people. Returns ok, or the reason it was refused.",
      inputSchema: {
        userId,
        role: ROLE.optional(),
        seesTeam: z.boolean().optional().describe("true: they see the team; false: their own only"),
      },
    },
    async ({ userId, role, seesTeam }) => {
      const levelled = role === undefined ? { ok: true } : ((await layer.setUserRole({ userId, role })) as { ok: boolean });
      if (!levelled.ok || seesTeam === undefined) return jsonContent(levelled);
      return jsonContent(await layer.setUserSeesTeam({ userId, seesTeam }));
    },
  );
}
