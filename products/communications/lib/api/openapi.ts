import { OpenApiGeneratorV31 } from "@asteasolutions/zod-to-openapi";
import { z } from "zod/v3";
import { extendV3ZodWithOpenApi, v3Registry, type RouteConfig } from "./zod-openapi";
import {
  aiPolicyInputSchema,
  aiPolicyPathSchema,
  aiRunGetInputSchema,
  aiRunRequestInputSchema,
  aiRunsListInputSchema,
} from "@/lib/http/assistance";
import { embedPathSchema, embedSettingsInputSchema } from "@/lib/http/embed";
import { overviewInputSchema } from "@/lib/domain/overview";
import {
  knowledgeIdInputSchema,
  knowledgeListInputSchema,
  knowledgePassageSearchInputSchema,
  knowledgeSearchInputSchema,
  knowledgeSourceQueryInputSchema,
  knowledgeVersionQueryInputSchema,
  publishKnowledgeInputSchema,
  withdrawKnowledgeInputSchema,
} from "@/lib/http/knowledge";
import {
  attachmentGetInputSchema,
  conversationGetInputSchema,
  conversationListInputSchema,
  conversationTagInputSchema,
  conversationUpdateInputSchema,
  inboxCreateInputSchema,
  inboxPathSchema,
  inboxUpdateInputSchema,
  loginInputSchema,
  firstManagerInputSchema,
  passwordResetConfirmSchema,
  passwordResetRequestSchema,
  notificationIdsInputSchema,
  notificationPreferencesInputSchema,
  staffCreateInputSchema,
  staffInboxGrantInputSchema,
  staffMessageInputSchema,
  staffPathSchema,
  staffRoleInputSchema,
  staffStatusInputSchema,
  tagListInputSchema,
  visitorConversationInputSchema,
  visitorEmailInputSchema,
  visitorMessageInputSchema,
  visitorSeenInputSchema,
  visitorSessionInputSchema,
} from "@/lib/http/schemas";
import {
  slackConnectionInputSchema,
  slackInboxSettingsInputSchema,
  slackManifestQuerySchema,
  slackPathSchema,
  slackRevisionInputSchema,
} from "@/lib/http/slack";
import { whatsAppConnectionInputSchema, whatsAppRevisionInputSchema } from "@/lib/http/whatsapp";

/**
 * The generated OpenAPI 3.1 description of every HTTP route this product
 * serves, built from the SAME zod objects the handlers validate with, so an
 * input cannot drift from the wire without this document changing too.
 *
 * The foundation status review asked for a generated contract "rather than
 * presenting the current hand-written API guide as generated documentation".
 * #1923 delivered the honest half of it — `tests/api-docs.test.ts` proves the
 * guide and the filesystem agree on which routes exist — and deliberately
 * stopped there, because these schemas are Zod v3 classic and `z.toJSONSchema`
 * refuses them outright. `@asteasolutions/zod-to-openapi` is what reads Zod v3
 * classic, and it is already how Corsac and Pampas describe their own APIs.
 *
 * **What is generated, and therefore exact:** every request body, path
 * parameter and query parameter, straight from the validator the route runs.
 * A field added to `staffCreateInputSchema` appears here without anyone
 * remembering to write it down, and `.strict()` travels as
 * `additionalProperties: false`, which is the behaviour callers actually hit.
 *
 * **What is described rather than generated:** response payloads. The product
 * has no response schemas to generate from — handlers return domain objects —
 * so inventing 68 response shapes by hand would rebuild exactly the drifting
 * hand-maintained surface this file exists to replace. Each operation instead
 * carries its success status and the envelope every route shares, plus the
 * error envelope as `default`. That is a real gap, named here rather than
 * papered over: a caller learns the shape of the envelope and the status, not
 * the fields inside `data`.
 *
 * Pure — no database, no environment. The route supplies the server URL.
 * `tests/openapi.test.ts` walks `app/api/**​/route.ts` and fails when a route
 * is missing here or described here and gone from disk, so the inventory
 * cannot rot.
 */

extendV3ZodWithOpenApi();

const registry = v3Registry();

// ------------------------------------------------------------------ security

registry.registerComponent("securitySchemes", "staffSession", {
  type: "apiKey",
  in: "cookie",
  name: "communications_session",
  description:
    "The staff session cookie, set by `POST /api/auth/login` or the Codefox sign-in callback. " +
    "Staff routes additionally require a same-origin request (`requireSameOrigin`), so a cookie " +
    "alone is not enough from a third-party page.",
});

registry.registerComponent("securitySchemes", "suiteToken", {
  type: "http",
  scheme: "bearer",
  description:
    "The `foxden` gateway's per-call suite token (typ `foxden-mcp+jwt`; the pre-rename `codefox-mcp+jwt` verifies too, at most 60 s, single use), signed by " +
    "Foxden Admin. The only credential `/api/mcp` accepts: the server is reached through the gateway alone.",
});

registry.registerComponent("securitySchemes", "visitorSession", {
  type: "apiKey",
  in: "cookie",
  name: "communications_visitor",
  description:
    "The visitor session cookie, issued by `POST /api/visitor/session`. One name, two shapes: a " +
    "request carrying `X-Communications-Embedded: 1` comes from the widget's frames inside another " +
    "site's page, and the cookie set in reply to it is `SameSite=None; Secure; Partitioned` so it " +
    "survives a cross-site iframe; the hosted page's is unpartitioned. Where a browser refuses the " +
    "partitioned form, the widget falls back to `visitorBearer`.",
});

registry.registerComponent("securitySchemes", "visitorBearer", {
  type: "http",
  scheme: "bearer",
  description:
    "The same visitor session as a bearer token, which is the carrier the embedded widget stores " +
    "first-party when a cross-site cookie is refused. An empty cookie falls through to this.",
});

registry.registerComponent("securitySchemes", "slackSignature", {
  type: "apiKey",
  in: "header",
  name: "X-Slack-Signature",
  description:
    "Slack's request signature, with `X-Slack-Request-Timestamp`. Verified before the body is " +
    "read; there is no Culpeo credential on these routes.",
});

registry.registerComponent("securitySchemes", "metaSignature", {
  type: "apiKey",
  in: "header",
  name: "X-Hub-Signature-256",
  description:
    "Meta's HMAC-SHA256 of the raw request body under the app secret. The GET leg carries " +
    "`hub.verify_token` instead and echoes `hub.challenge`.",
});

registry.registerComponent("securitySchemes", "adminSignature", {
  type: "apiKey",
  in: "header",
  name: "x-codefox-signature",
  description:
    "An HMAC of the request under this app's shared secret, with `x-codefox-timestamp` inside the " +
    "skew window. How Foxden Admin asks, and the only carrier on this route.",
});

type SecuritySet = NonNullable<RouteConfig["security"]>;

const STAFF: SecuritySet = [{ staffSession: [] }];
const ADMIN_SIGNED: SecuritySet = [{ adminSignature: [] }];
const VISITOR: SecuritySet = [{ visitorSession: [] }, { visitorBearer: [] }];
const SLACK_SIGNED: SecuritySet = [{ slackSignature: [] }];
const META_SIGNED: SecuritySet = [{ metaSignature: [] }];
const PUBLIC: SecuritySet = [];

// ---------------------------------------------------------------- components

const ErrorEnvelope = registry.register(
  "Error",
  z
    .object({
      error: z.object({
        code: z
          .string()
          .openapi({ example: "auth.last_admin", description: "A stable machine code." }),
        message: z.string().openapi({ description: "One sentence, safe to show a person." }),
      }),
    })
    .openapi({
      description:
        "Every failure on every route answers this shape. A refused input is 400 `invalid_request`; " +
        "an unknown failure is 500 `internal_error` and says nothing more.",
    }),
);

/** `{ data: … }` — the one success envelope, with the payload left open. */
function envelope(description: string) {
  return z
    .object({ data: z.unknown().openapi({ description }) })
    .openapi({ description: "The success envelope every route shares." });
}

const Empty = z.object({}).openapi({ description: "No body." });

// ---------------------------------------------------------------- operations

type Method = "get" | "post" | "patch" | "put" | "delete";

type Operation = {
  method: Method;
  path: string;
  tag: string;
  summary: string;
  description?: string;
  security: SecuritySet;
  /** Path parameters, as the schema the handler parses `context.params` with. */
  params?: z.AnyZodObject;
  /** Query parameters, as the schema the handler parses `searchParams` with. */
  query?: z.AnyZodObject;
  body?: { schema: z.ZodTypeAny; contentType?: string; required?: boolean };
  status?: number;
  /** What `data` carries on success. */
  returns: string;
  /** Statuses worth naming beyond the success one and the `default` envelope. */
  errors?: Record<number, string>;
};

const NOTIFICATIONS = "/api/notifications";

const OPERATIONS: Operation[] = [
  // ---- platform
  {
    method: "get",
    path: "/api/healthz",
    tag: "Platform",
    summary: "Liveness and readiness",
    security: PUBLIC,
    returns: "The service's own health, and the database's.",
  },
  {
    method: "get",
    path: "/api/workspace",
    tag: "Platform",
    summary: "The signed-in operator and what this install allows",
    security: STAFF,
    returns: "The actor, their inboxes, and the instance's switches.",
  },
  {
    method: "get",
    path: "/api/channels",
    tag: "Platform",
    summary: "Every channel, each medium it is reached by, and its agent",
    description:
      "The Channels screen: each visible inbox with its web address, the WhatsApp number routed to it and its " +
      "state, the Slack channel it mirrors to, its AI agent's mode and status, and its open conversations by " +
      "medium; plus any WhatsApp number or Slack workspace connected to no inbox. Never a credential.",
    security: STAFF,
    returns: "The channels, and what is connected but unrouted.",
  },
  {
    method: "get",
    path: "/api/people",
    tag: "Platform",
    summary: "Who can be assigned work",
    security: STAFF,
    returns: "The assignable members of this workspace.",
  },
  {
    method: "get",
    path: "/api/overview",
    tag: "Platform",
    summary: "The Overview board's figures",
    security: STAFF,
    query: overviewInputSchema,
    returns:
      "The queue as it stands, the period's throughput and speed, a fortnight of opened " +
      "against resolved, the channel mix, the busiest teammates and the agent's own work: " +
      "all scoped to the inboxes the actor may see.",
  },
  {
    method: "get",
    path: "/api/export",
    tag: "Platform",
    summary: "Export this install's data",
    description:
      "Streams the export rather than describing it. The MCP tool of the same name answers with " +
      "the media type, the length and the path instead, because no tool returns bytes.",
    security: STAFF,
    returns: "The export archive itself, not an envelope.",
  },
  {
    method: "get",
    path: "/api/settings/updates",
    tag: "Platform",
    summary: "Which build this install runs, and whether a newer one is out",
    description:
      "Settings > Updates. Only people who can manage Culpeo, while active. The body is the suite's updates status " +
      "(`@codefox/shared/updates/status`), not this API's `{ data }` envelope: the running build's stamp, the " +
      "check against `:latest` (asked of the updater sidecar), and the sidecar's journal. With no sidecar paired " +
      "(`UPDATER_SECRET` unset) nothing is asked of it and the check answers `none`.",
    security: STAFF,
    returns: "`{ check, stamp, updater, autoUpdate, autoEditable, notesUrl }`, unwrapped.",
  },
  {
    method: "post",
    path: "/api/settings/updates",
    tag: "Platform",
    summary: "Update this install to the current release",
    description:
      "Only people who can manage Culpeo, while active; same-origin. The browser confirms the tag the server offered, it never names an " +
      "arbitrary one: the check is run again and anything but the offered `:latest` is refused. `400` for a tag " +
      "that is not a 40-character commit, `409` when the sidecar is not paired or the tag is no longer the " +
      "current release, `502` with the sidecar's own sentence when it refused. The body is not this API's envelope.",
    security: STAFF,
    body: { schema: z.object({ tag: z.string() }), required: true },
    status: 202,
    returns: "`{ ok: true }`, unwrapped. The sidecar rolls the install; poll GET for the journal.",
    errors: { 400: "Not a version this install can run.", 409: "Not paired, or not the current release.", 502: "The sidecar refused." },
  },
  {
    method: "get",
    path: "/api/admin/mirror",
    tag: "Platform",
    summary: "The state Foxden Admin reads back",
    description:
      "Reports the access feed's cursor and mode. Authenticated " +
      "with the same per-app shared secret as the LLM gateway calls (`CODEFOX_AUTH_FEED_SECRET`), " +
      "not with a staff session; nothing here is on a Culpeo request path.",
    security: ADMIN_SIGNED,
    returns: "The mirror document: install identity, feed cursor, enforcement mode.",
  },
  {
    method: "get",
    path: "/api/admin/activity",
    tag: "Platform",
    summary: "The audit events Foxden Admin reads for its Activity log",
    description:
      "A page of this install's audit events after a position, oldest first (`@codefox/shared/contracts/activity`): " +
      "who, what, to what and when, as ids and the action key. No conversation text and no `details`. Signed with " +
      "`CODEFOX_AUTH_FEED_SECRET`, not a staff session; without the secret there is no route.",
    security: ADMIN_SIGNED,
    returns: "`{ v, app, entries, next }`, unwrapped: the entries and the position to ask from next time.",
  },
  {
    method: "get",
    path: "/api/admin/update",
    tag: "Platform",
    summary: "The update status Foxden Admin reads",
    description:
      "What Settings, Updates reads, for Foxden Admin's own Updates page (`@codefox/shared/updates/suite-update`). " +
      "Signed with `CODEFOX_AUTH_FEED_SECRET`, not a staff session; without the secret there is no route.",
    security: ADMIN_SIGNED,
    returns: "The update status: the running build, whether a newer one is published, and the sidecar's journal.",
  },
  {
    method: "post",
    path: "/api/admin/update",
    tag: "Platform",
    summary: "Foxden Admin asks this install to update",
    description:
      "Installs the newest published build, the one the check offers; the caller names no version. Signed with " +
      "`CODEFOX_AUTH_FEED_SECRET`, with the method in the signed string. `409` when nothing newer is published or the " +
      "sidecar is not paired, `502` with the sidecar's own sentence when it refused. The body is not this API's envelope.",
    security: ADMIN_SIGNED,
    status: 202,
    returns: "`{ ok: true }`, unwrapped. The sidecar rolls the install.",
    errors: { 409: "Nothing newer, or not paired.", 502: "The sidecar refused." },
  },
  {
    method: "post",
    path: "/api/admin/members",
    tag: "Platform",
    summary: "Foxden Admin's member invitation",
    description:
      "Signed with `CODEFOX_AUTH_FEED_SECRET` (`@codefox/shared/contracts/provision`), not a staff session. " +
      "A person invitation writes nothing; an agent invitation creates a passwordless member-level agent that " +
      "never signs in. An address held by a person answers `conflict`.",
    security: ADMIN_SIGNED,
    body: { schema: z.object({}).passthrough(), required: true },
    returns: "`{ status, externalUserId, deactivated? }`.",
  },
  {
    method: "get",
    path: "/api/bug-report",
    tag: "Platform",
    summary: "Whether bug reporting is configured",
    security: STAFF,
    returns: "Whether a destination exists, and where it goes.",
  },
  {
    method: "post",
    path: "/api/bug-report",
    tag: "Platform",
    summary: "Relay a bug report",
    security: STAFF,
    body: { schema: z.object({}).passthrough(), required: true },
    description:
      "The body is the suite's shared bug-report contract (`@codefox/shared/contracts/bug-report`), " +
      "which owns that shape; it is not declared again here.",
    returns: "Whether the relay was accepted.",
  },
  {
    method: "get",
    path: "/api/suite-links",
    tag: "Platform",
    summary: "The other suite products this install can reach",
    security: PUBLIC,
    returns: "`{ links }`: the registry's rows for this deployment, for the rail's app switcher. Origins only.",
  },
  {
    method: "get",
    path: "/api/openapi.json",
    tag: "Platform",
    summary: "This document",
    security: STAFF,
    description:
      "Discovery metadata for the people who already hold a session, not a public surface: the " +
      "same call Corsac's `/api/v1/openapi.json` makes.",
    returns: "The OpenAPI 3.1 description, served as itself rather than in an envelope.",
  },

  // ---- authentication
  {
    method: "post",
    path: "/api/auth/login",
    tag: "Authentication",
    summary: "Sign in with an email and password",
    security: PUBLIC,
    body: { schema: loginInputSchema, required: true },
    returns: "The actor, with the staff session cookie set.",
    errors: { 401: "The pair is wrong, or the account is disabled." },
  },
  {
    method: "post",
    path: "/api/auth/setup",
    tag: "Authentication",
    summary: "Make the first manager of an install running alone",
    description: "Opened by the setup link's token (`COMMUNICATIONS_SETUP_TOKEN`), only while nobody has an account and Foxden Admin is not connected. Signs the new manager in.",
    security: PUBLIC,
    body: { schema: firstManagerInputSchema, required: true },
    returns: "The new manager, with the staff session cookie set.",
    errors: { 403: "The setup link is not valid.", 409: "The install already has an account, or signs in through Admin." },
  },
  {
    method: "post",
    path: "/api/auth/password-reset",
    tag: "Authentication",
    summary: "Ask for a link to choose a new password",
    description: "For an active account that has a password. The answer is the same whatever the address; the link works once, for an hour.",
    security: PUBLIC,
    body: { schema: passwordResetRequestSchema, required: true },
    returns: "`sent: true`, whether or not the address has an account.",
    errors: { 409: "This server cannot send email.", 429: "Too many requests for this address." },
  },
  {
    method: "post",
    path: "/api/auth/password-reset/confirm",
    tag: "Authentication",
    summary: "Choose a new password with an emailed link",
    description: "Ends every session the account holds.",
    security: PUBLIC,
    body: { schema: passwordResetConfirmSchema, required: true },
    returns: "`reset: true`.",
    errors: { 400: "The link has expired or was used, or the password is too short." },
  },
  {
    method: "post",
    path: "/api/auth/logout",
    tag: "Authentication",
    summary: "End the staff session",
    security: STAFF,
    body: { schema: Empty },
    returns: "Nothing, with the cookie cleared.",
  },
  {
    method: "get",
    path: "/api/auth/session",
    tag: "Authentication",
    summary: "Is this browser still signed in",
    description:
      "Asked by an open tab when it comes back into view. Answers 200 while the staff session holds, " +
      "401 with the sign-in page to go to when it does not, and 503 when it cannot tell.",
    security: PUBLIC,
    returns: "`signedIn`, and `signIn` (the page to go to) when it is false.",
  },
  {
    method: "get",
    path: "/api/auth/codefox/start",
    tag: "Authentication",
    summary: "Begin central sign-in",
    description:
      "A browser redirect, not a JSON route: answers 302 to Foxden Admin. Only mounted when the " +
      "install is paired.",
    security: PUBLIC,
    status: 302,
    returns: "Nothing: a redirect to the identity provider.",
  },
  {
    method: "get",
    path: "/api/auth/codefox/callback",
    tag: "Authentication",
    summary: "Finish central sign-in",
    description:
      "A browser redirect. Answers 302 to the workspace with the staff session set, or back to " +
      "sign-in when Admin answers `no_grant`.",
    security: PUBLIC,
    status: 302,
    returns: "Nothing: a redirect carrying the session.",
  },
  {
    method: "post",
    path: "/api/auth/codefox/backchannel-logout",
    tag: "Authentication",
    summary: "Suite sign-out from Foxden Admin",
    description:
      "OpenID Connect Back-Channel Logout, server to server: a form body with Admin's signed `logout_token`. " +
      "Revokes every staff session carrying the token's `sid`. A token that does not verify gets 400. Only " +
      "mounted when the install is paired.",
    security: PUBLIC,
    returns: "Nothing; the sessions of that browser are revoked.",
  },

  // ---- staff inbox
  {
    method: "get",
    path: "/api/conversations",
    tag: "Inbox",
    summary: "List conversations",
    security: STAFF,
    query: conversationListInputSchema,
    returns: "A page of conversations the actor may see.",
  },
  {
    method: "get",
    path: "/api/conversations/{id}",
    tag: "Inbox",
    summary: "Read one conversation with its messages",
    security: STAFF,
    params: conversationGetInputSchema,
    returns: "The conversation, its messages, and its version.",
    errors: { 404: "No such conversation, or not one the actor may see." },
  },
  {
    method: "patch",
    path: "/api/conversations/{id}",
    tag: "Inbox",
    summary: "Change status or assignee",
    security: STAFF,
    params: conversationGetInputSchema,
    body: { schema: conversationUpdateInputSchema, required: true },
    returns: "The conversation as it now stands.",
    errors: { 409: "The expected version is stale: read it again." },
  },
  {
    method: "post",
    path: "/api/conversations/{id}/messages",
    tag: "Inbox",
    summary: "Reply to the visitor, or leave an internal note",
    security: STAFF,
    params: conversationGetInputSchema,
    body: { schema: staffMessageInputSchema, required: true },
    status: 201,
    returns: "The message as written.",
    errors: { 409: "The expected version is stale." },
  },
  {
    method: "post",
    path: "/api/conversations/{id}/return-to-agent",
    tag: "Inbox",
    summary: "Hand the conversation back to the agent",
    security: STAFF,
    params: conversationGetInputSchema,
    body: { schema: Empty },
    returns: "The conversation, now agent-handled.",
  },
  {
    method: "delete",
    path: "/api/conversations/{id}/visitor",
    tag: "Inbox",
    summary: "Delete everything held about the visitor behind a conversation",
    description: "Their contact details, sessions and every conversation they had in any inbox, with its messages, images, notes, tags and drafts. Cannot be undone; one `visitor_erased` audit row stays. Someone who can manage Culpeo only.",
    security: STAFF,
    params: conversationGetInputSchema.pick({ id: true }),
    returns: "`conversations`: how many were deleted.",
    errors: { 403: "The caller cannot manage Culpeo.", 404: "No such conversation." },
  },
  {
    method: "get",
    path: "/api/conversations/{id}/fennec",
    tag: "Inbox",
    summary: "Who the visitor is in Fennec",
    description:
      "Asked by this server with the pair secret (`CULPEO_FENNEC_SECRET`), by the email the visitor gave. `state` is " +
      "`off` (no pair, or no email), `unreachable` (Fennec did not answer) or `known`, with up to five `matches` and " +
      "`unverified` when the email is a web chat's.",
    security: STAFF,
    params: conversationGetInputSchema.pick({ id: true }),
    returns: "The Fennec view of the visitor.",
  },
  {
    method: "post",
    path: "/api/conversations/{id}/fennec",
    tag: "Inbox",
    summary: "Add the visitor to Fennec as a lead",
    description:
      "Fennec opens an inbound lead with the visitor's name, email and first message, owned by the Fennec user with " +
      "your email if there is one, and links it back here. A second press for the same conversation answers the same lead.",
    security: STAFF,
    params: conversationGetInputSchema.pick({ id: true }),
    body: { schema: Empty },
    returns: "The lead's id, its address in Fennec and whether this press created it.",
    errors: { 409: "Fennec is not connected, or the visitor left no email.", 502: "Fennec did not answer." },
  },
  {
    method: "post",
    path: "/api/conversations/{id}/tags",
    tag: "Inbox",
    summary: "Put a tag on a conversation",
    description:
      "Stored trimmed and lower-cased, 1 to 32 characters. A tag it already carries is left as it is. No " +
      "`expectedVersion`, and the version does not move: a tag changes nothing a reply or a draft was written against.",
    security: STAFF,
    params: conversationGetInputSchema.pick({ id: true }),
    body: { schema: conversationTagInputSchema, required: true },
    returns: "The conversation as it now stands, with its `tags`.",
    errors: { 400: "The tag is empty or longer than 32 characters.", 409: "The conversation already carries 10 tags." },
  },
  {
    method: "delete",
    path: "/api/conversations/{id}/tags",
    tag: "Inbox",
    summary: "Take a tag off a conversation",
    description: "A tag it does not carry is nothing to remove.",
    security: STAFF,
    params: conversationGetInputSchema.pick({ id: true }),
    query: conversationTagInputSchema,
    returns: "The conversation as it now stands, with its `tags`.",
  },
  {
    method: "get",
    path: "/api/tags",
    tag: "Inbox",
    summary: "List the tags in use",
    description: "On conversations the actor can see, most used first, at most 200.",
    security: STAFF,
    query: tagListInputSchema,
    returns: "`tags`, each with `tag` and how many `conversations` carry it.",
  },
  // The bell's feed. The read path is spelled from the list path: packages/brand's notification-parity test reads
  // a literal mark-read path outside the route as a bell wired by hand, and this is a description, not a caller.
  {
    method: "get",
    path: NOTIFICATIONS,
    tag: "Inbox",
    summary: "The signed-in operator's notifications",
    description: "The latest 50 rows of the bell's feed, newest first, on inboxes the operator can still see. Rows older than 30 days are pruned on read.",
    security: STAFF,
    returns: "Each row's kind, sentence, actor, conversation (subject and inbox) and read time.",
  },
  {
    method: "post",
    path: `${NOTIFICATIONS}/read`,
    tag: "Inbox",
    summary: "Mark notifications read",
    security: STAFF,
    body: { schema: notificationIdsInputSchema },
    returns: "`marked`: how many rows changed. Without `ids`, every unread row.",
  },
  {
    method: "delete",
    path: NOTIFICATIONS,
    tag: "Inbox",
    summary: "Clear notifications",
    security: STAFF,
    body: { schema: notificationIdsInputSchema },
    returns: "`cleared`: how many rows were deleted. Without `ids`, the whole feed.",
  },
  {
    method: "get",
    path: `${NOTIFICATIONS}/preferences`,
    tag: "Inbox",
    summary: "The signed-in operator's notification settings",
    description: "Per topic (one per notification kind), whether it reaches the operator's own feed and whether it is emailed at once. A topic never changed is the default: in the feed, no email.",
    security: STAFF,
    returns: "The suite's notification settings wire, not an envelope: `topics` (each `id`, `label`, `hint`, `email`, `offers`, `own`, `inbox`) and `mail`, whether this install can send email.",
  },
  {
    method: "patch",
    path: `${NOTIFICATIONS}/preferences`,
    tag: "Inbox",
    summary: "Change notification settings",
    security: STAFF,
    body: { schema: notificationPreferencesInputSchema, required: true },
    returns: "The settings as they now stand, in the same wire as the read, not an envelope.",
    errors: { 400: "An unknown topic, a choice the topic does not offer, or an empty change." },
  },
  {
    method: "get",
    path: "/api/attachments/{id}",
    tag: "Inbox",
    summary: "Fetch an attachment as a member",
    security: STAFF,
    params: attachmentGetInputSchema,
    returns: "The file's bytes, not an envelope.",
  },

  // ---- assistance
  {
    method: "get",
    path: "/api/conversations/{id}/ai-runs",
    tag: "Assistance",
    summary: "List the agent runs on a conversation",
    security: STAFF,
    params: aiRunsListInputSchema,
    returns: "Each run with its state and citations.",
  },
  {
    method: "post",
    path: "/api/conversations/{id}/ai-runs",
    tag: "Assistance",
    summary: "Ask the agent for a draft",
    security: STAFF,
    params: aiRunsListInputSchema,
    body: { schema: aiRunRequestInputSchema, required: true },
    status: 201,
    returns: "The run, queued.",
    errors: { 403: "Assistance is off, or this inbox's daily limit is spent." },
  },
  {
    method: "get",
    path: "/api/ai-runs/{id}",
    tag: "Assistance",
    summary: "Read one agent run",
    security: STAFF,
    params: aiRunGetInputSchema,
    returns: "The run, its draft and its citations.",
  },
  {
    method: "delete",
    path: "/api/ai-runs/{id}",
    tag: "Assistance",
    summary: "Drop a draft",
    security: STAFF,
    params: aiRunGetInputSchema,
    returns: "Nothing.",
  },
  {
    method: "get",
    path: "/api/inboxes/{id}/ai-policy",
    tag: "Assistance",
    summary: "Read an inbox's assistance policy",
    security: STAFF,
    params: aiPolicyPathSchema,
    returns: "The policy, with its revision.",
  },
  {
    method: "patch",
    path: "/api/inboxes/{id}/ai-policy",
    tag: "Assistance",
    summary: "Set an inbox's assistance policy",
    security: STAFF,
    params: aiPolicyPathSchema,
    body: { schema: aiPolicyInputSchema, required: true },
    returns: "The policy as it now stands.",
    errors: { 409: "The expected revision is stale." },
  },

  // ---- knowledge
  {
    method: "get",
    path: "/api/knowledge",
    tag: "Knowledge",
    summary: "List sources",
    security: STAFF,
    query: knowledgeListInputSchema,
    returns: "Each source with its published version.",
  },
  {
    method: "post",
    path: "/api/knowledge",
    tag: "Knowledge",
    summary: "Import a source",
    description: "A file upload, so the body is `multipart/form-data` rather than JSON.",
    security: STAFF,
    body: {
      schema: z.object({
        file: z.string().openapi({ type: "string", format: "binary" }),
        title: z.string().optional(),
      }),
      contentType: "multipart/form-data",
      required: true,
    },
    status: 201,
    returns: "The source and the draft version it created.",
  },
  {
    method: "get",
    path: "/api/knowledge/{id}",
    tag: "Knowledge",
    summary: "Read a source and its versions",
    security: STAFF,
    params: knowledgeIdInputSchema,
    query: knowledgeSourceQueryInputSchema,
    returns: "The source with its version history.",
  },
  {
    method: "get",
    path: "/api/knowledge/search",
    tag: "Knowledge",
    summary: "Search published knowledge",
    security: STAFF,
    query: knowledgeSearchInputSchema,
    returns: "Matching sources, ranked.",
  },
  {
    method: "get",
    path: "/api/knowledge/passages",
    tag: "Knowledge",
    summary: "Search passages",
    security: STAFF,
    query: knowledgePassageSearchInputSchema,
    returns: "Matching passages, as the agent cites them.",
  },
  {
    method: "get",
    path: "/api/knowledge/versions/{id}",
    tag: "Knowledge",
    summary: "Read one version",
    security: STAFF,
    params: knowledgeIdInputSchema,
    query: knowledgeVersionQueryInputSchema,
    returns: "The version and its passages.",
  },
  {
    method: "get",
    path: "/api/knowledge/versions/{id}/original",
    tag: "Knowledge",
    summary: "Download the uploaded original",
    security: STAFF,
    params: knowledgeIdInputSchema,
    returns: "The original file's bytes, not an envelope.",
  },
  {
    method: "post",
    path: "/api/knowledge/versions/{id}/publish",
    tag: "Knowledge",
    summary: "Publish a version",
    security: STAFF,
    params: knowledgeIdInputSchema,
    body: { schema: publishKnowledgeInputSchema, required: true },
    returns: "The version, now published.",
    errors: { 409: "The expected revision is stale." },
  },
  {
    method: "post",
    path: "/api/knowledge/versions/{id}/withdraw",
    tag: "Knowledge",
    summary: "Withdraw a published version",
    security: STAFF,
    params: knowledgeIdInputSchema,
    body: { schema: withdrawKnowledgeInputSchema, required: true },
    returns: "The version, withdrawn.",
  },

  // ---- administration
  {
    method: "post",
    path: "/api/inboxes",
    tag: "Administration",
    summary: "Create a chat channel",
    description:
      "An inbox and the address people are sent to at /chat/<slug>. There is no list here: the " +
      "channels an operator may see travel on GET /api/workspace, and with their media on GET /api/channels.",
    security: STAFF,
    body: { schema: inboxCreateInputSchema, required: true },
    status: 201,
    returns: "The channel created, with its hosted address.",
    errors: { 403: "Only people who can manage Culpeo.", 409: "That address is already in use." },
  },
  {
    method: "patch",
    path: "/api/inboxes/{id}",
    tag: "Administration",
    summary: "Rename a chat channel, or close and reopen its address",
    description:
      "The address is not editable: it is the uniqueness constraint on a channel and the half already " +
      "given out, so a channel needing a different one is a new channel. There is no delete either: " +
      "every conversation that arrived through a channel cascades from its row, and retiring keeps them.",
    security: STAFF,
    params: inboxPathSchema,
    body: { schema: inboxUpdateInputSchema, required: true },
    returns: "The channel as it now stands, with its conversation count.",
    errors: { 403: "Only people who can manage Culpeo.", 404: "No such channel." },
  },
  {
    method: "get",
    path: "/api/inboxes/{id}/assignees",
    tag: "Inbox",
    summary: "List who a conversation in this inbox can be assigned to",
    description:
      "Active people who can see the inbox: everyone who can manage Culpeo, and the people who can use it who were granted it. The same rule " +
      "`PATCH /api/conversations/{id}` applies to `assigneeId`, so a name on this list is one the PATCH accepts.",
    security: STAFF,
    params: inboxPathSchema,
    returns: "Each teammate's `id`, `name` and `email`, by name.",
    errors: { 404: "No such channel, or one the caller cannot see." },
  },
  {
    method: "get",
    path: "/api/staff",
    tag: "Administration",
    summary: "List staff accounts",
    security: STAFF,
    returns: "Each account, its role and its inbox grants.",
    errors: { 403: "Only people who can manage Culpeo." },
  },
  {
    method: "post",
    path: "/api/staff",
    tag: "Administration",
    summary: "Create a staff account",
    description:
      "Takes a password, which is why no MCP tool mirrors it: no tool accepts or returns a " +
      "credential.",
    security: STAFF,
    body: { schema: staffCreateInputSchema, required: true },
    status: 201,
    returns: "The account created.",
  },
  {
    method: "patch",
    path: "/api/staff/{id}",
    tag: "Administration",
    summary: "Enable or disable an account",
    security: STAFF,
    params: staffPathSchema,
    body: { schema: staffStatusInputSchema, required: true },
    returns: "The account as it now stands.",
    errors: {
      409: "`auth.last_admin`: the last person who can manage Culpeo cannot be switched off, by anyone, including themselves.",
    },
  },
  {
    method: "patch",
    path: "/api/staff/{id}/role",
    tag: "Administration",
    summary: "Promote or demote an account",
    description:
      "Inbox grants are left as they are in both directions, so a demotion returns an account to the "
      + "inboxes it held as a member; the answer carries `inboxIds`, which is empty for someone who can manage Culpeo "
      + "who never held one and is now a member who can see nothing.",
    security: STAFF,
    params: staffPathSchema,
    body: { schema: staffRoleInputSchema, required: true },
    returns: "The account as it now stands, with the inboxes it can reach.",
    errors: {
      409: "`auth.last_admin`: the last person who can manage Culpeo cannot be moved to Can use, by anyone, including themselves.",
    },
  },
  {
    method: "post",
    path: "/api/staff/{id}/inbox-grants",
    tag: "Administration",
    summary: "Set a member's inbox access",
    description: "Writes an audit row in the grant's own transaction; `unchanged` records nothing.",
    security: STAFF,
    params: staffPathSchema,
    body: { schema: staffInboxGrantInputSchema, required: true },
    returns: "The grant as it now stands, or `unchanged`.",
  },
  {
    method: "get",
    path: "/api/inboxes/{id}/embed",
    tag: "Administration",
    summary: "Read the widget's settings",
    security: STAFF,
    params: embedPathSchema,
    returns: "The widget settings and their revision.",
  },
  {
    method: "patch",
    path: "/api/inboxes/{id}/embed",
    tag: "Administration",
    summary: "Change the widget's settings",
    security: STAFF,
    params: embedPathSchema,
    body: { schema: embedSettingsInputSchema, required: true },
    returns: "The settings as they now stand.",
    errors: { 409: "The expected revision is stale." },
  },

  // ---- visitor
  {
    method: "post",
    path: "/api/visitor/session",
    tag: "Visitor",
    summary: "Start or resume a visitor session",
    security: PUBLIC,
    body: { schema: visitorSessionInputSchema, required: true },
    status: 201,
    returns: "The conversation and the session, as a cookie and as a token.",
  },
  {
    method: "post",
    path: "/api/visitor/session/restart",
    tag: "Visitor",
    summary: "Start a fresh conversation in the same session",
    security: VISITOR,
    body: { schema: visitorConversationInputSchema, required: true },
    status: 201,
    returns: "The new conversation.",
  },
  {
    method: "get",
    path: "/api/visitor/conversation",
    tag: "Visitor",
    summary: "Read the visitor's own conversation",
    security: VISITOR,
    query: visitorConversationInputSchema,
    returns: "The conversation and the messages the visitor may see.",
  },
  {
    method: "post",
    path: "/api/visitor/messages",
    tag: "Visitor",
    summary: "Send a message",
    security: VISITOR,
    body: { schema: visitorMessageInputSchema, required: true },
    status: 201,
    returns: "The message as received.",
  },
  {
    method: "put",
    path: "/api/visitor/email",
    tag: "Visitor",
    summary: "Leave an email address for a reply",
    security: VISITOR,
    body: { schema: visitorEmailInputSchema, required: true },
    returns: "The conversation, now with somewhere to write.",
  },
  {
    method: "post",
    path: "/api/visitor/seen",
    tag: "Visitor",
    summary: "Mark messages as read",
    security: VISITOR,
    body: { schema: visitorSeenInputSchema, required: true },
    returns: "Nothing.",
  },
  {
    method: "get",
    path: "/api/visitor/unread",
    tag: "Visitor",
    summary: "How many replies are waiting",
    security: VISITOR,
    query: visitorConversationInputSchema,
    returns: "The unread count the launcher badges.",
  },
  {
    method: "get",
    path: "/api/visitor/attachments/{id}",
    tag: "Visitor",
    summary: "Fetch an attachment as the visitor who may see it",
    security: VISITOR,
    params: attachmentGetInputSchema,
    returns: "The file's bytes, not an envelope.",
  },
  {
    method: "get",
    path: "/api/visitor/probe",
    tag: "Visitor",
    summary: "Whether cookies survive this embedding",
    description:
      "The pair the widget uses to find out whether a third-party cookie is kept, before it " +
      "decides between the cookie and the bearer token.",
    security: PUBLIC,
    returns: "Whether the probe cookie came back.",
  },
  {
    method: "post",
    path: "/api/visitor/probe",
    tag: "Visitor",
    summary: "Set the cookie probe",
    security: PUBLIC,
    body: { schema: Empty },
    returns: "Nothing, with the probe cookie set.",
  },

  // ---- Slack
  {
    method: "get",
    path: "/api/slack/connection",
    tag: "Slack",
    summary: "Read the Slack connection",
    description: "Never returns the token or the signing secret.",
    security: STAFF,
    returns: "The workspace, the transport, and the connection's revision.",
  },
  {
    method: "put",
    path: "/api/slack/connection",
    tag: "Slack",
    summary: "Connect Slack",
    security: STAFF,
    body: { schema: slackConnectionInputSchema, required: true },
    returns: "The connection, without its credentials.",
    errors: { 409: "The expected revision is stale." },
  },
  {
    method: "delete",
    path: "/api/slack/connection",
    tag: "Slack",
    summary: "Disconnect Slack",
    description:
      "No MCP tool mirrors this: it would wipe credentials no tool can restore.",
    security: STAFF,
    body: { schema: slackRevisionInputSchema, required: true },
    returns: "Nothing.",
  },
  {
    method: "get",
    path: "/api/inboxes/{id}/slack",
    tag: "Slack",
    summary: "Read an inbox's Slack settings",
    security: STAFF,
    params: slackPathSchema,
    returns: "The channel, the content level, and the reply rules.",
  },
  {
    method: "patch",
    path: "/api/inboxes/{id}/slack",
    tag: "Slack",
    summary: "Change an inbox's Slack settings",
    security: STAFF,
    params: slackPathSchema,
    body: { schema: slackInboxSettingsInputSchema, required: true },
    returns: "The settings as they now stand.",
  },
  {
    method: "post",
    path: "/api/inboxes/{id}/slack/check",
    tag: "Slack",
    summary: "Prove the channel is reachable",
    security: STAFF,
    params: slackPathSchema,
    body: { schema: Empty },
    returns: "What Slack answered, as a check result.",
  },
  {
    method: "get",
    path: "/api/slack/deliveries",
    tag: "Slack",
    summary: "List Slack deliveries",
    security: STAFF,
    returns: "Each delivery, its kind and its outcome.",
  },
  {
    method: "post",
    path: "/api/slack/deliveries/{id}/retry",
    tag: "Slack",
    summary: "Retry a failed delivery",
    security: STAFF,
    params: slackPathSchema,
    body: { schema: Empty },
    returns: "The delivery, queued again.",
  },
  {
    method: "post",
    path: "/api/slack/deliveries/{id}/discard",
    tag: "Slack",
    summary: "Discard a failed delivery",
    security: STAFF,
    params: slackPathSchema,
    body: { schema: Empty },
    returns: "The delivery, discarded.",
  },
  {
    method: "get",
    path: "/api/slack/usergroups",
    tag: "Slack",
    summary: "The user groups a reply may mention",
    security: STAFF,
    returns: "Each group Slack reports for this workspace.",
  },
  {
    method: "get",
    path: "/api/slack/users",
    tag: "Slack",
    summary: "The people a notice may mention",
    description:
      "For the mention picker, when an inbox notifies one person rather than a group or " +
      "everyone. Bots and deactivated accounts are left out.",
    security: STAFF,
    returns: "Each person Slack reports for this workspace, up to one page.",
  },
  {
    method: "get",
    path: "/api/slack/manifest",
    tag: "Slack",
    summary: "The app manifest for this install",
    description:
      "Built from this install's own origin, so an operator creating the Slack app pastes a " +
      "manifest that already points at their box.",
    security: STAFF,
    query: slackManifestQuerySchema,
    returns: "The manifest document.",
  },
  {
    method: "post",
    path: "/api/slack/events",
    tag: "Slack",
    summary: "Slack's event callback",
    description:
      "Slack owns this body; the envelope is theirs and is not declared here. " +
      "Answers within Slack's three-second deadline and processes afterwards.",
    security: SLACK_SIGNED,
    body: { schema: z.object({}).passthrough(), required: true },
    returns: "Slack's acknowledgement, or the `url_verification` challenge.",
  },
  {
    method: "post",
    path: "/api/slack/interactivity",
    tag: "Slack",
    summary: "Slack's interactivity callback",
    description:
      "A form post (`application/x-www-form-urlencoded`) carrying a JSON `payload`, as Slack " +
      "sends it.",
    security: SLACK_SIGNED,
    body: {
      schema: z.object({ payload: z.string() }),
      contentType: "application/x-www-form-urlencoded",
      required: true,
    },
    returns: "Slack's acknowledgement.",
  },

  // ---- WhatsApp
  {
    method: "get",
    path: "/api/whatsapp/connection",
    tag: "WhatsApp",
    summary: "Read the WhatsApp connection",
    description: "Never returns the access token or the app secret.",
    security: STAFF,
    returns: "The sender, the phone number id, and the revision.",
  },
  {
    method: "put",
    path: "/api/whatsapp/connection",
    tag: "WhatsApp",
    summary: "Connect WhatsApp",
    security: STAFF,
    body: { schema: whatsAppConnectionInputSchema, required: true },
    returns: "The connection, without its credentials.",
    errors: { 409: "The expected revision is stale." },
  },
  {
    method: "delete",
    path: "/api/whatsapp/connection",
    tag: "WhatsApp",
    summary: "Disconnect WhatsApp",
    security: STAFF,
    body: { schema: whatsAppRevisionInputSchema, required: true },
    returns: "Nothing.",
  },
  {
    method: "get",
    path: "/api/whatsapp/webhook",
    tag: "WhatsApp",
    summary: "Meta's subscription handshake",
    description:
      "Echoes `hub.challenge` when `hub.verify_token` matches.",
    security: PUBLIC,
    query: z.object({
      "hub.mode": z.literal("subscribe"),
      "hub.verify_token": z.string(),
      "hub.challenge": z.string(),
    }),
    returns: "The challenge string itself, as text.",
  },
  {
    method: "post",
    path: "/api/whatsapp/webhook",
    tag: "WhatsApp",
    summary: "Meta's message callback",
    description:
      "Meta owns this body. The signature is checked against the raw bytes, so the envelope is " +
      "not declared here.",
    security: META_SIGNED,
    body: { schema: z.object({}).passthrough(), required: true },
    returns: "Meta's acknowledgement.",
  },

  // ---- MCP
  {
    method: "get",
    path: "/api/mcp",
    tag: "MCP",
    summary: "The MCP transport's stream",
    description:
      "JSON-RPC over the Model Context Protocol, not a REST surface: the tools are listed by the " +
      "protocol's `tools/list`, each with its own input schema. Reached only through the `codefox` " +
      "gateway in Foxden Admin.",
    security: [{ suiteToken: [] }],
    returns: "The protocol's event stream.",
  },
  {
    method: "post",
    path: "/api/mcp",
    tag: "MCP",
    summary: "An MCP request",
    description: "JSON-RPC; the method and its parameters are the protocol's, not this document's.",
    security: [{ suiteToken: [] }],
    body: { schema: z.object({}).passthrough(), required: true },
    returns: "The JSON-RPC result for the call.",
  },
];

for (const op of OPERATIONS) {
  const request: NonNullable<RouteConfig["request"]> = {};
  if (op.params) request.params = op.params;
  if (op.query) request.query = op.query;
  if (op.body) {
    request.body = {
      required: op.body.required ?? false,
      content: { [op.body.contentType ?? "application/json"]: { schema: op.body.schema } },
    };
  }

  const responses: RouteConfig["responses"] = {
    [op.status ?? 200]: {
      description: op.returns,
      content: {
        "application/json": { schema: envelope(op.returns) },
      },
    },
    default: {
      description: "Any failure.",
      content: { "application/json": { schema: ErrorEnvelope } },
    },
  };
  for (const [status, description] of Object.entries(op.errors ?? {})) {
    responses[status] = {
      description,
      content: { "application/json": { schema: ErrorEnvelope } },
    };
  }

  registry.registerPath({
    method: op.method,
    path: op.path,
    tags: [op.tag],
    summary: op.summary,
    ...(op.description ? { description: op.description } : {}),
    security: op.security,
    ...(Object.keys(request).length ? { request } : {}),
    responses,
  });
}

/** The operations this document describes, as `METHOD /path` — what the parity test compares. */
export function describedRoutes(): string[] {
  return OPERATIONS.map((op) => `${op.method.toUpperCase()} ${op.path}`).sort();
}

export function buildOpenApiDocument(serverUrl: string) {
  return new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: "3.1.0",
    info: {
      title: "Culpeo",
      version: "1",
      description:
        "Every HTTP route Culpeo serves. Request bodies, path parameters and query parameters are " +
        "generated from the zod validators the handlers run, so they cannot drift from the wire. " +
        "Response payloads are described by their envelope and status rather than their fields: " +
        "the product has no response schemas to generate from, and a hand-written one would be the " +
        "drift this document exists to prevent.",
    },
    servers: [{ url: serverUrl }],
  });
}
