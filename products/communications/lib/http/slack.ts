import { z } from "zod/v3";
import { AppError } from "@/lib/errors";

export const slackPathSchema = z.object({ id: z.string().uuid() }).strict();

// The webhook URL is write-only and is checked in full by lib/slack/settings.ts; here only its size is bounded, as
// are the channel link and labels.
export const slackInboxSettingsInputSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  delivery: z.enum(["off", "webhook", "app"]).optional(),
  webhookUrl: z.string().max(300).optional(),
  content: z.enum(["full", "summary", "metadata"]).optional(),
  mention: z.enum(["none", "here", "group", "person"]).optional(),
  mentionGroupId: z.string().max(40).nullable().optional(),
  mentionGroupLabel: z.string().max(200).nullable().optional(),
  mentionUserId: z.string().max(40).nullable().optional(),
  mentionUserLabel: z.string().max(200).nullable().optional(),
  channel: z.string().max(300).optional(),
  channelLabel: z.string().max(200).nullable().optional(),
  openThreadsFor: z.enum(["needs_people", "every_conversation"]).optional(),
  // Replying from the thread (slice 3). Absent leaves the inbox as it is; "off" is every inbox's starting value.
  threadReplies: z.enum(["off", "visitor", "note"]).optional(),
}).strict();

export function parseSlackInboxSettingsInput(value: unknown): z.infer<typeof slackInboxSettingsInputSchema> {
  const result = slackInboxSettingsInputSchema.safeParse(value);
  if (!result.success) throw new AppError("invalid_slack_settings", 400, "Supply the revision you last read and only the Slack fields: delivery off, webhook or app, content full, summary or metadata, mention none, here, group or person, and when to open threads.");
  return result.data;
}

/**
 * The per-inbox settings as an MCP tool takes them (`lib/mcp/slack-tools.ts`): the same fields as the HTTP body,
 * plus the inbox the path would have named — and deliberately **without `webhookUrl`**. An incoming webhook URL is
 * a credential: anyone holding it can post into that channel. A credential passed as a tool argument travels
 * through the agent's transcript and whatever logs sit between it and here, and pasting one stays a Settings
 * action for the same reason connecting a Slack app does.
 */
export const slackInboxSettingsToolInputSchema = slackInboxSettingsInputSchema
  .omit({ webhookUrl: true })
  .extend({ inboxId: z.string().uuid() })
  .strict();

/** One delivery, for the MCP retry and discard tools. */
export const slackDeliveryToolInputSchema = z.object({ id: z.string().uuid() }).strict();

/** One inbox, for the MCP reads and for Check. */
export const slackInboxToolInputSchema = z.object({ inboxId: z.string().uuid() }).strict();

export const slackManifestQuerySchema = z.object({
  variant: z.enum(["notifications", "app", "socket"]),
  transport: z.enum(["http", "socket"]).optional(),
  name: z.string().max(100).optional(),
}).strict();

// Bot token and signing secret are write-only: checked with Slack, sealed, never returned.
export const slackConnectionInputSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  transport: z.enum(["http", "socket"]).optional(),
  botToken: z.string().min(1).max(300),
  signingSecret: z.string().max(200).optional(),
  // Socket Mode's app-level token (slice 6). Write-only, like the other two: never returned, logged or audited.
  appToken: z.string().max(300).optional(),
  confirmWorkspaceChange: z.boolean().optional(),
}).strict();

export function parseSlackConnectionInput(value: unknown): z.infer<typeof slackConnectionInputSchema> {
  const result = slackConnectionInputSchema.safeParse(value);
  if (!result.success) throw new AppError("invalid_slack_connection", 400, "Supply the revision you last read, the bot token and, the first time, the signing secret (HTTPS) or an app-level token (Socket Mode).");
  return result.data;
}

export const slackRevisionInputSchema = z.object({ expectedRevision: z.number().int().nonnegative() }).strict();
