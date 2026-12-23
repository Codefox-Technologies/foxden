import type { ToolServer as McpServer } from "../registry";
import { z } from "zod/v3";
import { jsonContent } from "../tool-kit";

/**
 * Every key's, and only ever the caller's own: no tool here reads or changes anybody else's. The bell, its
 * settings and Report a bug are Admin's tools (`../gone.ts`).
 */
export interface AccountLayer {
  getMyAccount(): Promise<unknown>;
  setMyCloudtalkAgent(input: { agentId: string }): Promise<unknown>;
}

export function registerAccountTools(server: McpServer, layer: AccountLayer): void {
  server.registerTool(
    "get_my_account",
    {
      title: "Read your own account",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Read your own account as Settings, Account shows it: your name, email and role, how you sign in (whether you have a " +
        "password here or sign in through Foxden Admin), your telephony agent id, whether you get new-lead alerts (and " +
        "whether the team's are on), and how many devices get your desktop notifications. Use it before changing any of them.",
      inputSchema: {},
    },
    async () => jsonContent(await layer.getMyAccount()),
  );

  server.registerTool(
    "set_my_cloudtalk_agent",
    {
      title: "Set your CloudTalk agent id",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Set your own CloudTalk agent id, as Settings, Account does, so the calls CloudTalk reports are filed under you: the " +
        "numeric Agent ID from CloudTalk (digits only), or blank to clear it.",
      inputSchema: { agentId: z.string().max(20).describe("Your numeric Agent ID, from CloudTalk's own settings, or an empty string to clear it") },
    },
    async (args) => jsonContent(await layer.setMyCloudtalkAgent(args)),
  );
}
