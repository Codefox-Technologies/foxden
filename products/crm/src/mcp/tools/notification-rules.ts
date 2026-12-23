import type { ToolServer as McpServer } from "../registry";
import { z } from "zod/v3";
import { AUDIENCES, NOTIFICATION_EVENTS } from "@/modules/notifications/events";

/**
 * The read is every key's; the write an admin's, registered only for an admin's key and refused by the
 * binding too.
 */
export interface NotificationRulesLayer {
  listNotificationRules(): Promise<unknown>;
  setNotificationRule(input: {
    event: (typeof NOTIFICATION_EVENTS)[number];
    audience?: (typeof AUDIENCES)[number];
    enabled?: boolean;
    windowDays?: number;
    escalateAt?: number;
  }): Promise<unknown>;
}

const json = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });

const EVENTS =
  "new_lead (a lead arriving), repeat_enquiry (a repeat enquiry folded onto an open lead), referral (a partner's referral), " +
  "partner_lead (a new partnership lead), missed_call (the missed-call rescue: a call-back task and a pop-up) and " +
  "outreach_move (a call, an email or a LinkedIn message moving a lead on its own)";

export function registerNotificationRuleTools(server: McpServer, layer: NotificationRulesLayer, isAdmin: boolean): void {
  server.registerTool(
    "list_notification_rules",
    {
      title: "List who is told what",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        `List the rules for each automatic behaviour that tells somebody or moves a record on its own: ${EVENTS}. ` +
        "Each has enabled (whether it happens at all: missed_call off raises no task, outreach_move off moves no lead), " +
        "audience (everyone, owner, `admins` (the managers) or nobody: who gets the pop-up; owner is the record's owner, else the managers), " +
        "channel (push) and, for missed_call, windowDays (how many days back a caller's attempts count) and escalateAt (the " +
        "attempt at which the call-back turns urgent). Each person's own new-lead switch (set_my_alerts) still takes them " +
        "off the three lead events; new_lead_alert_sources (list_settings) still says which channels' leads alert at all.",
      inputSchema: {},
    },
    async () => json(await layer.listNotificationRules()),
  );

  if (!isAdmin) return;

  server.registerTool(
    "set_notification_rule",
    {
      title: "Change who is told what",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        `Change one rule (managers only), as the bell or switch beside the behaviour does: ${EVENTS}. Send enabled to switch ` +
        "it on or off, audience for who hears (outreach_move tells nobody, so it takes enabled only), and for missed_call " +
        "windowDays (1 to 90) and escalateAt (2 to 20). Only the fields you send change. Audited; returns the rule.",
      inputSchema: {
        event: z.enum(NOTIFICATION_EVENTS).describe("Which behaviour"),
        enabled: z.boolean().optional().describe("Whether it happens at all"),
        audience: z.enum(AUDIENCES).optional().describe("Who hears: everyone, owner (the record's, else the managers), admins (the managers) or nobody"),
        windowDays: z.number().int().optional().describe("missed_call: how many days back a caller's attempts count"),
        escalateAt: z.number().int().optional().describe("missed_call: the attempt at which the call-back turns urgent"),
      },
    },
    async (args) => json(await layer.setNotificationRule(args)),
  );
}
