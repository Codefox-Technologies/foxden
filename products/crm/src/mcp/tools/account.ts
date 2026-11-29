import { BUG_KINDS, BUG_SEVERITIES } from "@codefox/shared/contracts/events";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";
import { jsonContent } from "../tool-kit";

/**
 * The caller's own corner over MCP (everything a screen does): Settings, Account (their CloudTalk agent,
 * their new-lead alerts, their devices), the bell's settings modal and its Clear, and the rail's Report a bug. Every
 * key's, and only ever the caller's own: no tool here reads or changes anybody else's. Bound in
 * `bindings/surfaces.ts`; faked in the tests.
 */
export interface AccountLayer {
  getMyAccount(): Promise<unknown>;
  setMyCloudtalkAgent(input: { agentId: string }): Promise<unknown>;
  getNotificationPreferences(): Promise<unknown>;
  setNotificationPreferences(input: { choices?: Record<string, string>; inbox?: Record<string, boolean>; digest?: string }): Promise<unknown>;
  clearMyNotifications(input: { ids?: string[] }): Promise<unknown>;
  reportBug(input: { kind: (typeof BUG_KINDS)[number]; severity: (typeof BUG_SEVERITIES)[number]; description: string; pageUrl?: string; route?: string }): Promise<unknown>;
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

  server.registerTool(
    "get_notification_preferences",
    {
      title: "Read your notification settings",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Read your own notification settings, as the bell's settings show them: for each topic its id, label, whether it " +
        "shows in your bell (inbox) and how it emails you (the choices it offers, such as now, digest or off), plus the " +
        "digest's schedule when this server sends one. The ids and choices are what set_notification_preferences takes.",
      inputSchema: {},
    },
    async () => jsonContent(await layer.getNotificationPreferences()),
  );

  server.registerTool(
    "set_notification_preferences",
    {
      title: "Change your notification settings",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Change your own notification settings, as the bell's settings do (and as an email's unsubscribe link does): choices " +
        "maps a topic id to one of the email choices that topic offers, inbox maps a topic id to true or false for your bell, " +
        "and digest picks the digest's schedule. Read get_notification_preferences first for the ids and choices; a topic or " +
        "a choice it does not offer is refused. Returns the settings as they now stand.",
      inputSchema: {
        choices: z.record(z.string()).optional().describe("Topic id to its email choice, e.g. {\"task_due\": \"off\"}"),
        inbox: z.record(z.boolean()).optional().describe("Topic id to whether it shows in your bell"),
        digest: z.string().max(40).optional().describe("The digest schedule, one of the options get_notification_preferences lists"),
      },
    },
    async (args) => jsonContent(await layer.setNotificationPreferences(args)),
  );

  server.registerTool(
    "clear_my_notifications",
    {
      title: "Clear notices from your bell",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Remove notices from your own bell, as its Clear does: the ids from list_my_notifications, or every notice when ids is " +
        "left out. A cleared notice is gone from the bell for good (mark_my_notifications_read only marks it read). Returns how " +
        "many were cleared.",
      inputSchema: {
        ids: z.array(z.string()).max(500).optional().describe("The notices to clear, from list_my_notifications; leave out for all"),
      },
    },
    async (args) => jsonContent(await layer.clearMyNotifications(args)),
  );

  server.registerTool(
    "report_bug",
    {
      title: "Report a bug in Fennec",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      description:
        "Report a bug or a feature request against Fennec, exactly as the rail's Report a bug dialog does: kind ('bug' or " +
        "'feature'), severity ('low', 'medium', 'high' or 'critical'), a description of at least ten characters, and " +
        "optionally the pageUrl or route it concerns. Answers with the reference the intake assigned. The reporter is you and " +
        "cannot be set. Refused when this instance has no bug-report destination configured. Each call is a new report.",
      inputSchema: {
        kind: z.enum(BUG_KINDS).describe("bug or feature"),
        severity: z.enum(BUG_SEVERITIES).describe("low, medium, high or critical"),
        description: z.string().min(10).max(5000).describe("What happened and what you expected, at least ten characters"),
        pageUrl: z.string().max(2000).optional().describe("The page it concerns"),
        route: z.string().max(300).optional().describe("The route it concerns, e.g. /deals/[id]"),
      },
    },
    async (args) => jsonContent(await layer.reportBug(args)),
  );
}
