import "server-only";
import { readPreferencesChange } from "@codefox/shared/notifications/email.ts";
import { connectActionRoute, connectStatusRoute } from "./bot-connect";
import { listMembers } from "./members";
import { inbox, inboxConn } from "./notifications";
import { recapEmailRoute, setGlossaryRoute, setRecapEmailRoute } from "./settings-handlers";
import type { McpToolset } from "./mcp-server";
import { errorResult, fromRoute, jsonResult, routeRequest, sessionOf, type Handler } from "./mcp-kit";
import { appBase } from "./deployment";

/** Every write runs the route's own rules, so a refusal and an activity-log row are the same as the button's. */

const setNotificationPreferencesTool: Handler = async (ctx, args) => {
  const recap: Record<string, unknown> = {};
  if (args.recap_email !== undefined) recap.enabled = args.recap_email;
  if (args.recap_email_invitees !== undefined) recap.invitees = args.recap_email_invitees;
  const body: Record<string, unknown> = {};
  if (args.inbox !== undefined) body.inbox = args.inbox;
  if (args.digest !== undefined) body.digest = args.digest;
  if (Object.keys(body).length > 0 || Object.keys(recap).length === 0) {
    // The route's own check: this product has bell switches only.
    const change = readPreferencesChange(body, await inbox.preferences(inboxConn(), ctx.userId));
    if (!change || Object.keys(change.email).length > 0) {
      return errorResult(
        "inbox maps a topic id to true or false (get_settings → notifications.topics lists them). Nothing was saved.",
      );
    }
    await inbox.applyPreferences(inboxConn(), ctx.userId, change);
  }
  if (Object.keys(recap).length > 0) {
    const res = await setRecapEmailRoute(sessionOf(ctx), routeRequest("PUT", "/api/settings/recap-email", { body: recap }));
    if (!res.ok) return fromRoute(res);
  }
  return jsonResult({
    ...(await inbox.preferences(inboxConn(), ctx.userId)),
    recapEmail: await (await recapEmailRoute(sessionOf(ctx))).json(),
  });
};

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

const listColleaguesTool: Handler = async (ctx) => {
  const members = (await listMembers(ctx.orgId))
    .filter((m) => m.status === "active")
    .map((m) => ({ id: m.id, name: m.name ?? null, email: m.email }));
  return jsonResult({ members });
};

const getNotetakerAccountsTool: Handler = async (ctx) => fromRoute(await connectStatusRoute(sessionOf(ctx)));

const signInNotetakerAccountTool: Handler = async (ctx, args) => {
  // No password, authenticator secret or one-time code ever passes through a tool, because its arguments stay in
  // the agent's transcript: a person types them in the Notetaker page's live browser.
  if (args.action !== "start" && args.action !== "stop") {
    return errorResult('action must be "start" or "stop". A code the provider asks for is typed by a person on the Notetaker page.');
  }
  const body: Record<string, unknown> = { action: args.action };
  if (args.action === "start") {
    if (args.account !== undefined) body.account = args.account;
    if (args.email !== undefined) body.email = args.email;
    if (args.allow_member !== undefined) body.allowMember = args.allow_member;
  }
  const connectPage = `${appBase()}/settings/notetaker${args.account === "zoom" || args.account === "teams" ? `?account=${args.account}` : ""}`;
  const res = await connectActionRoute(sessionOf(ctx), routeRequest("POST", "/api/connect", { body }));
  if (!res.ok) return fromRoute(res);
  return jsonResult({
    ...((await res.json()) as Record<string, unknown>),
    connectPage,
    note:
      "A password, an authenticator code or a captcha is entered by a person on the Notetaker page (connectPage), " +
      "never through a tool. Follow progress with get_notetaker_accounts.",
  });
};

export const workspaceToolset: McpToolset = [
  {
    def: {
      name: "set_notification_preferences",
      title: "Set my notification preferences",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Choose what reaches YOU: inbox maps a bell topic id to true (on) or false (off), and recap_email mails you " +
        "a recap of each meeting you own once its notes are ready. get_settings → notifications and recapEmail show " +
        "where each one stands. What you leave out is untouched. Returns the preferences as saved.",
      inputSchema: {
        type: "object",
        properties: {
          inbox: {
            type: "object",
            additionalProperties: { type: "boolean" },
            description: "Topic id to true or false, e.g. { \"notes_ready\": false }",
          },
          digest: { type: "string", description: "A digest option, where get_settings → notifications.digest offers one" },
          recap_email: { type: "boolean", description: "Email you a recap of meetings you own" },
          recap_email_invitees: {
            type: "boolean",
            description: "Also email it to the invitees who are members of this workspace and can open the meeting",
          },
        },
      },
    },
    handler: setNotificationPreferencesTool,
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
      name: "list_colleagues",
      title: "List the people in my workspace",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List the active people in your organization (id, name, email), as the share picker offers them: who " +
        "a meeting can be shared with by address (update_meeting → shared_with). Open to everyone.",
      inputSchema: { type: "object", properties: {} },
    },
    handler: listColleaguesTool,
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
        "Drive the Notetaker page's sign-in of the notetaker's own account: action 'start' opens its browser on " +
        "the account (google, zoom or teams) with the email to use, and the pages that ask for a password, a " +
        "code or a captcha go to a person in the Notetaker page's live browser (the result's connectPage); " +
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
];
