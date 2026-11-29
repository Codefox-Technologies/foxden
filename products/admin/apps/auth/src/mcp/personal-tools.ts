import { BUG_KINDS, BUG_SEVERITIES } from "@codefox/shared/contracts/events.ts";
import { relayBugReport } from "@codefox/shared/contracts/bug-report.ts";
import { readPreferencesChange } from "@codefox/shared/notifications/email.ts";
import { bugReportDestination, env } from "@/config/env";
import { db } from "@/db/client";
import { grantsForIdentity } from "@/modules/grants/service";
import { getIdentity, setIdentityName } from "@/modules/identities/service";
import { usageByApp, usageByDay, usageByModel, usageTotals } from "@/modules/llm/queries";
import { listMcpKeys, maySuiteConnect } from "@/modules/mcp-keys/service";
import { clearNotifications, listNotifications, markRead, unreadCount } from "@/modules/notifications/service";
import { applyPreferences, preferencesOf } from "@/modules/notifications/topics";
import { suiteRunWithoutAsking } from "@/modules/orgs/service";
import { followSignInName, getProfile, personalActivity, removePhoto, savePhoto } from "@/modules/profile/service";
import { toolError, toolText, type McpToolset } from "./protocol";
import { BadArgument, NO_ARGS, base64Arg, destructiveWrite, optionalBool, optionalInt, optionalStr, read, str, write } from "./kit";

/**
 * Each person's own corner of the console as MCP tools (MCP parity): their profile (You, AI usage,
 * Access, Activity, Connections), their notification bell and its settings, and the bug-report button. Every one
 * acts on the caller and nobody else: no tool here takes an identity id, as no form on those pages does, so a call
 * cannot be pointed at somebody else's profile. They are self-service writes, open to every management holder, and
 * the playground's demo visitor may use them as the pages let them.
 */

const MINE = { selfService: true, demoMayUse: true } as const;

/** Ids of the caller's own notifications, or undefined for all of them (the bell's "no body" case). */
function notificationIds(args: Record<string, unknown>): string[] | undefined {
  const value = args.ids;
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) throw new BadArgument("ids must be an array of notification ids.");
  return (value as string[]).slice(0, 500);
}

const IDS = {
  type: "array",
  items: { type: "string" },
  description: "Notification ids from list_my_notifications; leave out for all of them.",
} as const;

export const personalTools: McpToolset = [
  read(
    {
      name: "get_my_profile",
      title: "Get my profile",
      description:
        "Your own profile, as every product shows you: your name and whether you chose it, your photo's address " +
        "and where it came from, and the addresses to open in a browser to import a photo from Google or Microsoft.",
      inputSchema: NO_ARGS,
    },
    async (caller) => {
      const profile = await getProfile(db, caller.identityId);
      if (!profile) return toolError("Your profile could not be found. Sign in again.");
      const origin = env().APP_ORIGIN.replace(/\/+$/, "");
      return toolText({
        ...profile,
        importPhotoUrls: { google: `${origin}/api/profile/photo/google`, microsoft: `${origin}/api/profile/photo/microsoft` },
      });
    },
  ),

  write(
    {
      name: "set_my_name",
      title: "Set my name",
      description:
        "Set the name every connected product shows for you, within a minute. A Google or Microsoft sign-in no longer " +
        "overwrites a name you chose; followSignIn true gives that back, so your name follows your account from " +
        "your next sign-in.",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "The name you want to be shown by." },
          followSignIn: { type: "boolean", description: "true to let your Google or Microsoft account set your name again." },
        },
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      if (optionalBool(args, "followSignIn") === true) {
        await followSignInName(db, caller.identityId, caller.identityId);
        return toolText("Your name will follow your Google or Microsoft account from your next sign-in.");
      }
      await setIdentityName(db, caller.identityId, str(args, "name"), caller.identityId);
      return toolText("Name saved. Every connected product shows it within a minute.");
    },
    MINE,
  ),

  write(
    {
      name: "set_my_photo",
      title: "Set or remove my photo",
      description:
        "Upload your profile photo (PNG, JPEG or WebP, 256 KB at most, as base64), or remove it with remove true. " +
        "Every connected product shows the change within a minute.",
      inputSchema: {
        type: "object",
        properties: {
          photoBase64: { type: "string", description: "The image's bytes as base64 (or a foxden-file: handle)." },
          remove: { type: "boolean", description: "true to remove your photo instead." },
        },
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      if (optionalBool(args, "remove") === true) {
        await removePhoto(db, caller.identityId, caller.identityId);
        return toolText("Photo removed. Every connected product shows it within a minute.");
      }
      await savePhoto(db, caller.identityId, base64Arg(args, "photoBase64"), { source: "upload", actorIdentityId: caller.identityId });
      return toolText("Photo saved. Every connected product shows it within a minute.");
    },
    MINE,
  ),

  read(
    {
      name: "get_my_access",
      title: "Get my product access",
      description: "The products you can use and your level in each, as your profile's Access tab shows them.",
      inputSchema: NO_ARGS,
    },
    async (caller) => toolText(await grantsForIdentity(db, caller.identityId)),
  ),

  read(
    {
      name: "get_my_activity",
      title: "Get my activity",
      description: "What you did across the suite lately, newest first, as your profile's Activity tab shows it.",
      inputSchema: {
        type: "object",
        properties: { limit: { type: "integer", minimum: 1, maximum: 200, description: "Max entries (default 50, max 200)." } },
        additionalProperties: false,
      },
    },
    async (caller, args) => toolText(await personalActivity(db, caller.identityId, Math.min(optionalInt(args, "limit") ?? 50, 200))),
  ),

  read(
    {
      name: "get_my_ai_usage",
      title: "Get my AI usage",
      description:
        "The AI calls Foxden apps made for you and what they cost, by product, model and day, as your profile's AI " +
        "usage tab shows them. days is 7, 30 or 90 (default 30).",
      inputSchema: {
        type: "object",
        properties: { days: { type: "integer", enum: [7, 30, 90], description: "The window in days (default 30)." } },
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const days = optionalInt(args, "days") ?? 30;
      if (![7, 30, 90].includes(days)) throw new BadArgument("days must be 7, 30 or 90.");
      const options = { windowDays: days, identityId: caller.identityId };
      const [totals, byApp, byModel, byDay] = await Promise.all([
        usageTotals(db, options),
        usageByApp(db, options),
        usageByModel(db, options),
        usageByDay(db, options),
      ]);
      return toolText({ windowDays: days, totals, byApp, byModel, byDay });
    },
  ),

  read(
    {
      name: "list_my_connections",
      title: "List my assistant connections",
      description:
        "Your own live connections to the Foxden gateway (Connections): each key's label, when it was made and last " +
        "used, metadata only; whether you may connect; and whether assistants run without asking. revoke_mcp_key " +
        "ends one.",
      inputSchema: NO_ARGS,
    },
    async (caller) => {
      const [mine, canConnect, withoutAsking] = await Promise.all([
        listMcpKeys(db, caller.identityId),
        maySuiteConnect(db, caller.identityId),
        suiteRunWithoutAsking(db, caller.orgId),
      ]);
      const now = new Date();
      return toolText({
        connections: mine.filter((k) => !k.revokedAt && (!k.expiresAt || k.expiresAt > now)).map((k) => ({ ...k, thisConnection: k.id === caller.keyId || undefined })),
        canConnect,
        runWithoutAsking: withoutAsking,
      });
    },
  ),

  read(
    {
      name: "list_my_notifications",
      title: "List my notifications",
      description: "Your notification bell in Admin: the recent notifications, newest first, and how many are unread.",
      inputSchema: NO_ARGS,
    },
    async (caller) => {
      const [rows, unread] = await Promise.all([listNotifications(db, caller.identityId), unreadCount(db, caller.identityId)]);
      return toolText({ unread, notifications: rows });
    },
  ),

  write(
    {
      name: "mark_my_notifications_read",
      title: "Mark my notifications read",
      description: "Mark some of your notifications read (ids), or all of them when ids is left out.",
      inputSchema: { type: "object", properties: { ids: IDS }, additionalProperties: false },
    },
    async (caller, args) => toolText({ marked: await markRead(db, caller.identityId, notificationIds(args)) }),
    MINE,
  ),

  destructiveWrite(
    {
      name: "clear_my_notifications",
      title: "Clear my notifications",
      description: "Clear some of your notifications from your bell (ids), or all of them when ids is left out.",
      inputSchema: { type: "object", properties: { ids: IDS }, additionalProperties: false },
    },
    {
      arg: "ids",
      expect: (args) => (Array.isArray(args.ids) ? `${args.ids.length} notifications` : "all"),
      describe: 'Repeat "all" to clear every notification, or "N notifications" for the ids given.',
    },
    async (caller, args) => toolText({ cleared: await clearNotifications(db, caller.identityId, notificationIds(args)) }),
    MINE,
  ),

  read(
    {
      name: "get_my_notification_preferences",
      title: "Get my notification settings",
      description: "Which topics of Admin notifications reach your bell (access, health, AI, security, delivery).",
      inputSchema: NO_ARGS,
    },
    async (caller) => toolText(await preferencesOf(db, caller.identityId)),
  ),

  write(
    {
      name: "set_my_notification_preferences",
      title: "Change my notification settings",
      description:
        "Choose which topics reach your bell in Admin: inbox maps a topic to true or false. Admin sends no " +
        "notification email, so only the bell is chosen here. Answers with your settings after the change.",
      inputSchema: {
        type: "object",
        properties: {
          inbox: {
            type: "object",
            additionalProperties: { type: "boolean" },
            description: "Topic to on or off, e.g. { \"health\": false }; topics are listed by get_my_notification_preferences.",
          },
        },
        required: ["inbox"],
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const current = await preferencesOf(db, caller.identityId);
      const change = readPreferencesChange({ inbox: args.inbox }, current);
      if (!change) throw new BadArgument("inbox maps a topic to true or false.");
      const next = await db.transaction(async (tx) => {
        await applyPreferences(tx, caller.identityId, change);
        return preferencesOf(tx, caller.identityId);
      });
      return toolText(next);
    },
    MINE,
  ),

  write(
    {
      name: "report_bug",
      title: "Report a bug in Admin",
      description:
        "File a bug report or a feature request about Admin, as the console's bug-report button does: it goes to the " +
        "team's work tracker with you as the reporter, and the answer is the ticket's name.",
      inputSchema: {
        type: "object",
        properties: {
          kind: { type: "string", enum: [...BUG_KINDS], description: "bug, or feature for a request." },
          severity: { type: "string", enum: [...BUG_SEVERITIES], description: "How bad it is." },
          description: { type: "string", description: "What happened and what you expected, 10 to 5000 characters." },
          pageUrl: { type: "string", description: "The console page it happened on (optional)." },
          screenshots: {
            type: "array",
            description: "Images of it (optional), each as base64.",
            items: {
              type: "object",
              properties: {
                filename: { type: "string", description: "The image's file name." },
                contentType: { type: "string", description: "Its type, e.g. image/png." },
                contentBase64: { type: "string", description: "Its bytes as base64 (or a foxden-file: handle)." },
              },
              required: ["filename", "contentType", "contentBase64"],
              additionalProperties: false,
            },
          },
        },
        required: ["kind", "severity", "description"],
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const destination = bugReportDestination();
      if (!destination) return toolError("not_configured: bug reporting is not set up on this server.");
      const person = await getIdentity(db, caller.identityId);
      const result = await relayBugReport({
        body: {
          kind: str(args, "kind"),
          severity: str(args, "severity"),
          description: str(args, "description"),
          context: { pageUrl: optionalStr(args, "pageUrl") ?? null, capturedAt: new Date().toISOString() },
          ...(args.screenshots !== undefined ? { screenshots: args.screenshots } : {}),
        },
        destination,
        source: "management",
        orgId: caller.orgId,
        reporter: { email: caller.email, name: person?.name ?? null },
      });
      return result.status >= 400 ? toolError(JSON.stringify(result.body)) : toolText(result.body);
    },
    { ...MINE, openWorld: true },
  ),
];
