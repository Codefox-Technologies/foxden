import { z } from "zod/v3";
import { AppError } from "@/lib/errors";

export const slackPathSchema = z.object({ id: z.string().uuid() }).strict();

export const slackInboxSettingsInputSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  delivery: z.enum(["off", "app"]).optional(),
  content: z.enum(["full", "metadata"]).optional(),
  mention: z.enum(["none", "here"]).optional(),
  // The channel's link, parsed by lib/slack/settings.ts.
  channel: z.string().max(300).optional(),
  threadReplies: z.enum(["off", "visitor", "note"]).optional(),
}).strict();

export function parseSlackInboxSettingsInput(value: unknown): z.infer<typeof slackInboxSettingsInputSchema> {
  const result = slackInboxSettingsInputSchema.safeParse(value);
  if (!result.success) throw new AppError("invalid_slack_settings", 400, "Supply the revision you last read and only the Slack fields: delivery off or app, the channel, content full or metadata, mention none or here, and thread replies off, visitor or note.");
  return result.data;
}

/** The per-inbox settings as a tool takes them (`lib/mcp/slack-tools.ts`): the HTTP body, plus the inbox the path names. */
export const slackInboxSettingsToolInputSchema = slackInboxSettingsInputSchema.extend({ inboxId: z.string().uuid() }).strict();

/** One inbox, for the tools' reads and for Check. */
export const slackInboxToolInputSchema = z.object({ inboxId: z.string().uuid() }).strict();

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
