import "server-only";
import { bugReportResponse } from "@codefox/shared/contracts/bug-report";
import { BUG_KINDS, BUG_SEVERITIES } from "@codefox/shared/contracts/events.ts";
import { fileToolResult } from "@codefox/shared/mcp/file-result.ts";
import { readPreferencesChange } from "@codefox/shared/notifications/email.ts";
import { withUntrustedNote } from "@codefox/shared/mcp/tool-kit.ts";
import { activityPage } from "./activity";
import { connectActionRoute, connectStatusRoute } from "./bot-connect";
import { bugReportDestination } from "./bug-report";
import { scanRecentMeetings } from "./glossary-scan";
import { listMembers } from "./members";
import { applyPreferences, clearFeed, feedOf, markRead, preferencesOf } from "./notifications";
import { loadSetupFacts } from "./onboarding";
import { resolveImageForEmail, storedPhoto } from "./people-images";
import { installWideRefusal } from "./playground-limits";
import {
  applyUpdateRoute,
  autoUpdateRoute,
  failuresRoute,
  patchOrganizationRoute,
  setGlossaryRoute,
  setRecapEmailRoute,
  updatesStatusRoute,
} from "./settings-handlers";
import type { McpToolset } from "./mcp-server";
import { adminRefusal, errorResult, fromRoute, jsonResult, routeRequest, sessionOf, type Handler } from "./mcp-kit";
import { appBase } from "./deployment";

/**
 * The rest of the workspace over MCP: your bell and its preferences, your
 * recap email, the glossary's whole-list save and its scan, the people you
 * can share with, a teammate's photo, the company's name, the activity log,
 * the failure report, the setup checklist, updates, the notetaker's own
 * accounts, and the bug-report button.
 *
 * Every write runs the route's own rules (lib/settings-handlers.ts,
 * lib/bot-connect.ts), so a refusal and an activity-log row are the same as
 * the button's. Reads that a route answers with a single lookup call that
 * lookup behind the same gate (`adminRefusal`, the install-wide refusal).
 */

const idsArg = (raw: unknown): string[] | undefined =>
  Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : undefined;

// ---- The bell -----------------------------------------------------------------

const listNotificationsTool: Handler = async (ctx) =>
  // A notice names a meeting, whose title anyone on the invite can write.
  withUntrustedNote(jsonResult(await feedOf(ctx.userId)));

const markNotificationsReadTool: Handler = async (ctx, args) =>
  jsonResult({ marked: await markRead(ctx.userId, idsArg(args.ids)) });

const clearNotificationsTool: Handler = async (ctx, args) => {
  if (args.which !== "all" && args.which !== "listed") {
    return errorResult('which must be "all" (every notice) or "listed" (only the ids you send). Nothing was cleared.');
  }
  const ids = idsArg(args.ids) ?? [];
  if (args.which === "listed" && ids.length === 0) {
    return errorResult('With which "listed", send ids from list_notifications. Nothing was cleared.');
  }
  return jsonResult({ cleared: await clearFeed(ctx.userId, args.which === "all" ? undefined : ids) });
};

const setNotificationPreferencesTool: Handler = async (ctx, args) => {
  const body: Record<string, unknown> = {};
  if (args.inbox !== undefined) body.inbox = args.inbox;
  if (args.digest !== undefined) body.digest = args.digest;
  // The route's own check: this product has bell switches only, no email choice.
  const change = readPreferencesChange(body, await preferencesOf(ctx.userId));
  if (!change || Object.keys(change.email).length > 0) {
    return errorResult(
      "inbox maps a topic id to true or false (get_settings → notifications.topics lists them). Nothing was saved.",
    );
  }
  await applyPreferences(ctx.userId, change);
  return jsonResult(await preferencesOf(ctx.userId));
};

// ---- Your own settings ----------------------------------------------------------

const setRecapEmailTool: Handler = async (ctx, args) => {
  const body: Record<string, unknown> = {};
  if (args.enabled !== undefined) body.enabled = args.enabled;
  if (args.invitees !== undefined) body.invitees = args.invitees;
  return fromRoute(await setRecapEmailRoute(sessionOf(ctx), routeRequest("PUT", "/api/settings/recap-email", { body })));
};

// ---- The glossary ----------------------------------------------------------------

const setGlossaryTool: Handler = async (ctx, args) => {
  if (!Array.isArray(args.entries)) {
    return errorResult(
      "entries is required: the COMPLETE list of terms (start from get_glossary → terms), each { term, " +
        "sounds_like?, note? }; [] clears the glossary. Nothing was saved.",
    );
  }
  const entries = args.entries.map((e) => {
    if (!e || typeof e !== "object") return e;
    const { sounds_like, soundsLike, ...rest } = e as Record<string, unknown>;
    return { ...rest, ...(sounds_like !== undefined || soundsLike !== undefined ? { soundsLike: sounds_like ?? soundsLike } : {}) };
  });
  return fromRoute(await setGlossaryRoute(sessionOf(ctx), routeRequest("PUT", "/api/settings/glossary", { body: { entries } })), {
    untrusted: true,
  });
};

const scanMeetingsForGlossaryTool: Handler = async (ctx) => {
  const refusal = await adminRefusal(ctx, "scan meetings for the glossary");
  if (refusal) return errorResult(refusal);
  return jsonResult({
    queued: await scanRecentMeetings(ctx.orgId),
    message: "Queued. New suggestions appear in get_glossary → suggestions as each meeting is read.",
  });
};

// ---- People ------------------------------------------------------------------------

const listColleaguesTool: Handler = async (ctx) => {
  const members = (await listMembers(ctx.orgId))
    .filter((m) => m.status === "active")
    .map((m) => ({ id: m.id, name: m.name ?? null, email: m.email }));
  return jsonResult({ members });
};

const getPersonPhotoTool: Handler = async (ctx, args) => {
  const email = typeof args.email === "string" ? args.email.trim().toLowerCase() : "";
  if (!email.includes("@")) return errorResult("email is required: the person's email address.");
  const resolved = await resolveImageForEmail(ctx.orgId, email);
  if (!resolved) return errorResult(`No photo is known for ${email.slice(0, 80)}. Retrying will not help.`);
  if (resolved.source === "microsoft_directory") {
    const photo = storedPhoto(resolved.url);
    if (!photo) return errorResult(`No photo is known for ${email.slice(0, 80)}. Retrying will not help.`);
    const ext = photo.type.split("/")[1] ?? "img";
    return fileToolResult(
      { bytes: new Uint8Array(photo.bytes), mimeType: photo.type, fileName: `${email}.${ext}` },
      { email, source: resolved.source },
    );
  }
  return jsonResult({ email, source: resolved.source, url: resolved.url });
};

// ---- The company -----------------------------------------------------------------

const renameCompanyTool: Handler = async (ctx, args) => {
  if (typeof args.name !== "string") return errorResult("name is required: the company's name, one line.");
  return fromRoute(await patchOrganizationRoute(sessionOf(ctx), routeRequest("PATCH", "/api/settings/organization", { body: { name: args.name } })));
};

// ---- What managers read about the install ------------------------------------------

const getActivityLogTool: Handler = async (ctx, args) => {
  const refusal = await adminRefusal(ctx, "read the activity log");
  if (refusal) return errorResult(refusal);
  const before = typeof args.before === "string" && args.before.trim() ? args.before.trim() : null;
  return jsonResult(await activityPage(ctx.orgId, before));
};

const getMeetingFailuresTool: Handler = async (ctx, args) => {
  const limit = typeof args.limit === "number" && args.limit > 0 ? String(Math.trunc(args.limit)) : undefined;
  return fromRoute(await failuresRoute(sessionOf(ctx), routeRequest("GET", "/api/settings/failures", { query: { limit } })), {
    untrusted: true,
  });
};

const getSetupChecklistTool: Handler = async (ctx) => {
  const refusal = (await adminRefusal(ctx, "read the setup checklist")) ?? installWideRefusal(ctx);
  if (refusal) return errorResult(refusal);
  return jsonResult(await loadSetupFacts(sessionOf(ctx)));
};

const getUpdatesStatusTool: Handler = async (ctx) => fromRoute(await updatesStatusRoute(sessionOf(ctx)));

const applyUpdateTool: Handler = async (ctx, args) => {
  if (typeof args.tag !== "string" || !args.tag.trim()) {
    return errorResult("tag is required: the version get_updates_status → check.latest offers.");
  }
  return fromRoute(await applyUpdateRoute(sessionOf(ctx), routeRequest("POST", "/api/settings/updates", { body: { tag: args.tag.trim() } })));
};

const setAutoUpdateTool: Handler = async (ctx, args) =>
  fromRoute(await autoUpdateRoute(sessionOf(ctx), routeRequest("PATCH", "/api/settings/updates", { body: { autoUpdate: args.enabled } })));

// ---- The notetaker's own accounts ----------------------------------------------------

const getNotetakerAccountsTool: Handler = async (ctx) => fromRoute(await connectStatusRoute(sessionOf(ctx)));

const signInNotetakerAccountTool: Handler = async (ctx, args) => {
  // No password, authenticator secret or one-time code ever passes through a tool (packages/shared/src/mcp/
  // AGENTS.md: a tool argument lives in the agent's transcript): the bot hands those pages to a person in
  // the Connect page's live browser.
  if (args.action !== "start" && args.action !== "stop") {
    return errorResult('action must be "start" or "stop". A code the provider asks for is typed by a person on the Connect page.');
  }
  const body: Record<string, unknown> = { action: args.action };
  if (args.action === "start") {
    if (args.account !== undefined) body.account = args.account;
    if (args.email !== undefined) body.email = args.email;
    if (args.allow_member !== undefined) body.allowMember = args.allow_member;
  }
  const connectPage = `${appBase()}/connect${args.account === "zoom" || args.account === "teams" ? `?account=${args.account}` : ""}`;
  const res = await connectActionRoute(sessionOf(ctx), routeRequest("POST", "/api/connect", { body }));
  if (!res.ok) return fromRoute(res);
  return jsonResult({
    ...((await res.json()) as Record<string, unknown>),
    connectPage,
    note:
      "A password, an authenticator code or a captcha is entered by a person on the Connect page (connectPage), " +
      "never through a tool. Follow progress with get_notetaker_accounts.",
  });
};

// ---- The bug-report button -------------------------------------------------------------

const reportBugTool: Handler = async (ctx, args) => {
  const screenshots =
    typeof args.screenshot === "string" && args.screenshot.trim()
      ? [
          {
            filename: typeof args.screenshot_name === "string" && args.screenshot_name.trim() ? args.screenshot_name.trim() : "screenshot.png",
            contentType: typeof args.screenshot_mime_type === "string" ? args.screenshot_mime_type : "image/png",
            contentBase64: args.screenshot.replace(/^data:[^,]*,/, "").replace(/\s+/g, ""),
          },
        ]
      : undefined;
  const body = {
    kind: args.kind,
    severity: args.severity,
    description: args.description,
    context: {
      pageUrl: typeof args.page_url === "string" ? args.page_url : null,
      route: null,
      userAgent: "foxden MCP gateway",
      capturedAt: new Date().toISOString(),
    },
    ...(screenshots ? { screenshots } : {}),
  };
  const res = await bugReportResponse(routeRequest("POST", "/api/bug-report", { body }), {
    destination: bugReportDestination(),
    source: "recall",
    orgId: ctx.orgId,
    reporter: { email: ctx.email, name: null },
    notConfigured: "json",
  });
  if (res.status === 503) {
    return errorResult("Bug reporting is not set up on this install, so nothing was sent. Retrying will not help.");
  }
  if (res.status === 400) {
    return errorResult(
      `The report was refused as incomplete: kind (${BUG_KINDS.join(", ")}), severity ` +
        `(${BUG_SEVERITIES.join(", ")}) and a description of 10 to 5,000 characters are needed. Nothing was sent.`,
    );
  }
  return fromRoute(res);
};

export const workspaceToolset: McpToolset = [
  {
    def: {
      name: "list_notifications",
      title: "List my notifications",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Read YOUR bell: notices about your meetings (the notetaker failed or is waiting to be let in, notes " +
        "are ready, a meeting was shared with you), newest first, each with its id and whether it is read, " +
        "plus the unread count. mark_notifications_read and clear_notifications take the ids.",
      inputSchema: { type: "object", properties: {} },
    },
    handler: listNotificationsTool,
  },
  {
    def: {
      name: "mark_notifications_read",
      title: "Mark notifications read",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Mark notices in YOUR bell as read, as opening the bell does. Name them with ids from " +
        "list_notifications, or leave ids out to mark every notice read. Returns how many changed.",
      inputSchema: {
        type: "object",
        properties: {
          ids: { type: "array", items: { type: "string" }, description: "Notice ids from list_notifications (default: all)" },
        },
      },
    },
    handler: markNotificationsReadTool,
  },
  {
    def: {
      name: "clear_notifications",
      title: "Clear notifications",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      confirm: { arg: "which" },
      description:
        "Remove notices from YOUR bell for good, as its Clear button does: which 'all' clears every notice, " +
        "'listed' only the ids you send (from list_notifications). Nobody else's bell is touched.",
      inputSchema: {
        type: "object",
        properties: {
          which: { type: "string", enum: ["all", "listed"], description: "all: every notice; listed: only those in ids" },
          ids: { type: "array", items: { type: "string" }, description: "With listed: notice ids from list_notifications" },
        },
        required: ["which"],
      },
    },
    handler: clearNotificationsTool,
  },
  {
    def: {
      name: "set_notification_preferences",
      title: "Set my notification preferences",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Choose which notices reach YOUR bell: inbox maps a topic id to true (on) or false (off). " +
        "get_settings → notifications lists the topics and where each one stands. Topics you leave out are " +
        "untouched. Returns the preferences as saved.",
      inputSchema: {
        type: "object",
        properties: {
          inbox: {
            type: "object",
            additionalProperties: { type: "boolean" },
            description: "Topic id to true or false, e.g. { \"notes_ready\": false }",
          },
          digest: { type: "string", description: "A digest option, where get_settings → notifications.digest offers one" },
        },
      },
    },
    handler: setNotificationPreferencesTool,
  },
  {
    def: {
      name: "set_recap_email",
      title: "Set my recap email",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Turn YOUR recap email on or off: enabled sends you a recap after each meeting you own; invitees also " +
        "sends it to the workspace members you invited. Personal: it changes only your own switches. Refused " +
        "where the install cannot send mail (get_settings → recapEmail.available).",
      inputSchema: {
        type: "object",
        properties: {
          enabled: { type: "boolean", description: "Send yourself a recap after each meeting you own" },
          invitees: { type: "boolean", description: "Also send it to the workspace members you invited" },
        },
      },
    },
    handler: setRecapEmailTool,
  },
  {
    def: {
      name: "set_glossary",
      title: "Replace the meeting glossary",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Save the organization's meeting glossary as a whole, as the settings page's Save does: add, edit or " +
        "remove terms by sending the COMPLETE list (start from get_glossary → terms); [] clears it. Each " +
        "entry is a term, the misheard forms it is corrected from, and a note. It rewrites every meeting's " +
        "spelling from now on. Organization managers only.",
      inputSchema: {
        type: "object",
        properties: {
          entries: {
            type: "array",
            description: "The complete list of terms",
            items: {
              type: "object",
              properties: {
                term: { type: "string", description: "The spelling to keep" },
                sounds_like: { type: "array", items: { type: "string" }, description: "Misheard forms corrected to the term" },
                note: { type: "string", description: "A short note on what the term is" },
              },
              required: ["term"],
            },
          },
        },
        required: ["entries"],
      },
    },
    handler: setGlossaryTool,
  },
  {
    def: {
      name: "scan_meetings_for_glossary",
      title: "Scan recent meetings for glossary terms",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Have the AI read the organization's recent meetings that were never scanned and propose glossary " +
        "terms from them: how a glossary starts on an install that had meetings before. Each meeting is scanned " +
        "once, so calling it twice queues nothing new. Suggestions arrive in get_glossary. Managers only.",
      inputSchema: { type: "object", properties: {} },
    },
    handler: scanMeetingsForGlossaryTool,
  },
  {
    def: {
      name: "list_colleagues",
      title: "List the people in my workspace",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List the active people in your organization (id, name, email), as the share picker offers them: who " +
        "a meeting can be shared with by address (update_meeting → shared_with). Open to everyone; managers " +
        "see roles and invitations in list_members.",
      inputSchema: { type: "object", properties: {} },
    },
    handler: listColleaguesTool,
  },
  {
    def: {
      name: "get_person_photo",
      title: "Get a person's photo",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Get the photo the app shows for a person by email: a teammate's account picture, one imported from " +
        "the directory, or a Gravatar. A stored photo comes back as an image file; one held elsewhere as its " +
        "address. Only photos this organization holds are found.",
      inputSchema: {
        type: "object",
        properties: { email: { type: "string", description: "The person's email address" } },
        required: ["email"],
      },
    },
    handler: getPersonPhotoTool,
  },
  {
    def: {
      name: "rename_company",
      title: "Rename the company",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Correct the company's name, the one every 'Everyone at ...' line prints (it starts from the email " +
        "domain). Organization managers only. Refused while Codefox Admin holds the name: change it there. " +
        "The default sharing level is set_sharing_default.",
      inputSchema: {
        type: "object",
        properties: { name: { type: "string", description: "The company's name, one line" } },
        required: ["name"],
      },
    },
    handler: renameCompanyTool,
  },
  {
    def: {
      name: "get_activity_log",
      title: "Read the activity log",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Read this workspace's activity log, newest first, a page at a time: who deleted a meeting, changed a " +
        "setting, invited or switched off a person, and when. Pass the previous page's `next` as before for " +
        "the page after it. Organization managers only.",
      inputSchema: {
        type: "object",
        properties: { before: { type: "string", description: "The previous page's `next`, to read the page after it" } },
      },
    },
    handler: getActivityLogTool,
  },
  {
    def: {
      name: "get_meeting_failures",
      title: "Read the meeting failure report",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Read the organization's most recent meetings the notetaker failed to record, each with its cause, " +
        "and how many failed of each cause: how to see why meetings fail without access to the server. " +
        "Organization managers only.",
      inputSchema: {
        type: "object",
        properties: { limit: { type: "integer", minimum: 1, description: "How many recent failures to read (default 50)" } },
      },
    },
    handler: getMeetingFailuresTool,
  },
  {
    def: {
      name: "get_setup_checklist",
      title: "Read the setup checklist",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Read the 'Get your workspace ready' checklist: which setup steps this install has done (the notetaker " +
        "service, AI, sign-in, calendar, branding and the rest) and which are still open. Organization " +
        "managers only.",
      inputSchema: { type: "object", properties: {} },
    },
    handler: getSetupChecklistTool,
  },
  {
    def: {
      name: "get_updates_status",
      title: "Read the update status",
      annotations: { readOnlyHint: true, openWorldHint: true },
      description:
        "Read Settings → Updates: the version and build this install runs, whether a newer release is out " +
        "(check.latest), the updater's state, and whether automatic updates are on. Organization managers " +
        "only. apply_update installs the release it offers.",
      inputSchema: { type: "object", properties: {} },
    },
    handler: getUpdatesStatusTool,
  },
  {
    def: {
      name: "apply_update",
      title: "Install an update",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      confirm: { arg: "tag" },
      description:
        "Install the newer release get_updates_status offers: the server pulls it, backs up the database, " +
        "restarts on it, and rolls back by itself if it does not come up healthy. Everyone is briefly " +
        "disconnected. Only the release currently offered is accepted. Organization managers only.",
      inputSchema: {
        type: "object",
        properties: { tag: { type: "string", description: "The release to install, exactly as get_updates_status → check.latest" } },
        required: ["tag"],
      },
    },
    handler: applyUpdateTool,
  },
  {
    def: {
      name: "set_auto_update",
      title: "Turn automatic updates on or off",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Turn this install's automatic updates on or off: on, each new release is installed by itself, with " +
        "the same backup and rollback as apply_update. Turning it on needs the updater. Organization managers " +
        "only.",
      inputSchema: {
        type: "object",
        properties: { enabled: { type: "boolean", description: "true turns automatic updates on, false off" } },
        required: ["enabled"],
      },
    },
    handler: setAutoUpdateTool,
  },
  {
    def: {
      name: "get_notetaker_accounts",
      title: "Read the notetaker's accounts",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Read whether the notetaker is signed in to its own Google (Meet), Zoom and Microsoft (Teams) accounts, " +
        "and the state of a sign-in in progress (a code it is waiting for, a number to tap, or the live browser " +
        "it needs a person for). A manager sees the accounts' addresses; a member only whether each is signed in.",
      inputSchema: { type: "object", properties: {} },
    },
    handler: getNotetakerAccountsTool,
  },
  {
    def: {
      name: "sign_in_notetaker_account",
      title: "Start or stop the notetaker's account sign-in",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      description:
        "Drive the Connect page's sign-in of the notetaker's own account: action 'start' opens its browser on " +
        "the account (google, zoom or teams) with the email to use, and the pages that ask for a password, a " +
        "code or a captcha go to a person in the Connect page's live browser (the result's connectPage); " +
        "'stop' closes the browser, keeping what signed in. Managers only.",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["start", "stop"], description: "start a sign-in, or stop it" },
          account: { type: "string", enum: ["google", "zoom", "teams"], description: "Which account (default google)" },
          email: { type: "string", description: "With start: the notetaker account's email address" },
          allow_member: { type: "boolean", description: "With start: go ahead although the address is a workspace member's" },
        },
        required: ["action"],
      },
    },
    handler: signInNotetakerAccountTool,
  },
  {
    def: {
      name: "report_bug",
      title: "Report a bug",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      description:
        "Send a bug report or a feature request to Codefox, as the app's bug-report button does, signed with " +
        "your name and organization. Say what happened and what you expected in description; a screenshot " +
        "(base64) may ride along. Returns the ticket's reference.",
      inputSchema: {
        type: "object",
        properties: {
          kind: { type: "string", enum: [...BUG_KINDS], description: "bug, or feature for a request" },
          severity: { type: "string", enum: [...BUG_SEVERITIES], description: "How badly it gets in the way" },
          description: { type: "string", description: "What happened and what you expected, 10 to 5,000 characters" },
          page_url: { type: "string", description: "The address of the page it happened on" },
          screenshot: { type: "string", description: "A screenshot as base64 (or a data: URL)" },
          screenshot_mime_type: { type: "string", description: "The screenshot's type, e.g. image/png" },
          screenshot_name: { type: "string", description: "The screenshot's file name" },
        },
        required: ["kind", "severity", "description"],
      },
    },
    handler: reportBugTool,
  },
];
