import { BUG_KINDS, BUG_SEVERITIES } from "@codefox/shared/contracts/events.ts";
import { relayBugReport } from "@codefox/shared/contracts/bug-report.ts";
import { readPreferencesChange } from "@codefox/shared/notifications/email.ts";
import { bugReportDestination, env } from "@/config/env";
import { db } from "@/db/client";
import { grantsForIdentity } from "@/modules/grants/service";
import { getIdentity, setIdentityName } from "@/modules/identities/service";
import { applySuitePreferences, suiteFeed, suitePreferences, suiteSettle } from "@/modules/suite-inbox/service";
import { followSignInName, getProfile, removePhoto, savePhoto } from "@/modules/profile/service";
import { mountName, SUITE_PRODUCTS } from "@/suite-mcp/names";
import { toolError, toolText, type McpToolset } from "./protocol";
import { BadArgument, NO_ARGS, base64Arg, destructiveWrite, optionalBool, optionalStr, read, str, write } from "./kit";

/**
 * Every tool here acts on the caller and nobody else: none takes an identity id. Self-service writes, open to
 * every management holder and to the demo's visitor. The bell and the bug report are everybody's
 * (`everyonesTools`).
 */

const REPORTABLE = SUITE_PRODUCTS.map((p) => [mountName(p), p.app] as const);

const MINE = { selfService: true, demoMayUse: true } as const;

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
        "and where it came from, the products you can use and your level in each, and the addresses to open in a " +
        "browser to import a photo from Google or Microsoft.",
      inputSchema: NO_ARGS,
    },
    async (caller) => {
      const [profile, grants] = await Promise.all([getProfile(db, caller.identityId), grantsForIdentity(db, caller.identityId)]);
      if (!profile) return toolError("Your profile could not be found. Sign in again.");
      const origin = env().APP_ORIGIN.replace(/\/+$/, "");
      return toolText({
        ...profile,
        products: grants,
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
      name: "list_my_notifications",
      title: "List my notifications",
      description: "Your notifications from every product (the suite inbox your bell shows): the recent ones, newest first, and how many are unread.",
      inputSchema: NO_ARGS,
    },
    async (caller) => {
      const { data, unread } = await suiteFeed(caller.identityId, { limit: 30 });
      return toolText({ unread, notifications: data });
    },
  ),

  write(
    {
      name: "mark_my_notifications_read",
      title: "Mark my notifications read",
      description: "Mark some of your notifications read (ids), or all of them when ids is left out.",
      inputSchema: { type: "object", properties: { ids: IDS }, additionalProperties: false },
    },
    async (caller, args) => toolText({ marked: await suiteSettle(caller.identityId, "read", notificationIds(args)) }),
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
    async (caller, args) => toolText({ cleared: await suiteSettle(caller.identityId, "clear", notificationIds(args)) }),
    MINE,
  ),

  read(
    {
      name: "get_my_notification_preferences",
      title: "Get my notification settings",
      description: "Which topics of every product's notifications reach your bell, and which are emailed. Topics are named <app>:<topic>.",
      inputSchema: NO_ARGS,
    },
    async (caller) => toolText(await suitePreferences(caller.identityId)),
  ),

  write(
    {
      name: "set_my_notification_preferences",
      title: "Change my notification settings",
      description:
        "Choose which topics reach your bell, in any product: inbox maps a topic (named <app>:<topic>) to true or " +
        "false. Answers with your settings after the change.",
      inputSchema: {
        type: "object",
        properties: {
          inbox: {
            type: "object",
            additionalProperties: { type: "boolean" },
            description: "Topic to on or off, e.g. { \"management:health\": false }; topics are listed by get_my_notification_preferences.",
          },
        },
        required: ["inbox"],
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const current = await suitePreferences(caller.identityId);
      const change = readPreferencesChange({ inbox: args.inbox }, current);
      if (!change) throw new BadArgument("inbox maps a topic to true or false.");
      await applySuitePreferences(caller.identityId, change);
      return toolText(await suitePreferences(caller.identityId));
    },
    MINE,
  ),

  write(
    {
      name: "report_bug",
      title: "Report a bug",
      description:
        "File a bug report or a feature request about any app here (app), as the bug-report button in its sidebar does: " +
        "it goes to the work tracker of Foxden's makers with you as the reporter, and the answer is the ticket's name.",
      inputSchema: {
        type: "object",
        properties: {
          app: { type: "string", enum: REPORTABLE.map(([word]) => word), description: "The app it is about (default admin)." },
          kind: { type: "string", enum: [...BUG_KINDS], description: "bug, or feature for a request." },
          severity: { type: "string", enum: [...BUG_SEVERITIES], description: "How bad it is." },
          description: { type: "string", description: "What happened and what you expected, 10 to 5000 characters." },
          pageUrl: { type: "string", description: "The page it happened on (optional)." },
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
      const word = optionalStr(args, "app") ?? "admin";
      const about = REPORTABLE.find(([name]) => name === word);
      if (!about) throw new BadArgument(`app must be one of ${REPORTABLE.map(([name]) => name).join(", ")}.`);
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
        source: about[1],
        orgId: caller.orgId,
        reporter: { email: caller.email, name: person?.name ?? null },
      });
      return result.status >= 400 ? toolError(JSON.stringify(result.body)) : toolText(result.body);
    },
    { ...MINE, openWorld: true },
  ),
];

const EVERYONES = new Set([
  "list_my_notifications",
  "mark_my_notifications_read",
  "clear_my_notifications",
  "get_my_notification_preferences",
  "set_my_notification_preferences",
  "report_bug",
]);

/** What the gateway serves of Admin to somebody without a `management` grant. */
export const everyonesTools: McpToolset = personalTools.filter((tool) => EVERYONES.has(tool.def.name));
