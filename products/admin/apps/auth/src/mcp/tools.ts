import { readSetup } from "@/modules/setup/service";
import { revocationReasonSchema, type AppId } from "@codefox/shared/contracts/events.ts";
import { db } from "@/db/client";
import {
  grantsForIdentity,
  revokeApp,
  setAppRole,
} from "@/modules/grants/service";
import { answerAsk } from "@/modules/access-asks/service";
import {
  getIdentity,
  listIdentities,
  setIdentityStatus,
} from "@/modules/identities/service";
import {
  listPendingInvitations,
  revokeInvitation,
} from "@/modules/invitations/service";
import { MAX_PEOPLE, bringPeopleIn, levelsLike, parseAddresses } from "@/modules/invitations/bring-in";
import { invitationSenderFor } from "@/modules/invitations/sender";
import { isDemoVisitor } from "@/modules/signin/demo-door";
import { configuredApps } from "@/lib/configured-apps";
import { SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import { MAIL_OFF_COPY } from "@codefox/shared/email/outcome.ts";
import { listOrgs } from "@/modules/orgs/service";
import { describeInvitation, inviteIntoProduct } from "@/modules/provision/service";
import { roleScope } from "@/modules/mirror/service";
import { keyExpired, listAllMcpKeys, listMcpKeys, revokeMcpKey } from "@/modules/mcp-keys/service";
import { listAgentOAuthClients } from "@/modules/mcp-oauth/service";
import {
  createSubscription,
  deleteSubscription,
  lastDeliveries,
  listSubscriptions,
} from "@/modules/suite-events/service";
import { SUITE_EVENT_TYPES } from "@codefox/shared/contracts/suite-events.ts";
import { toolError, toolText, type McpToolset } from "./protocol";
import {
  APP_ID,
  BadArgument,
  ELEVATION_REFUSAL,
  IDENTITY_ID,
  LIMIT,
  NO_ARGS,
  ORG_ID,
  ROLE,
  app,
  destructiveWrite,
  identityOf,
  limit,
  optionalStr,
  read,
  refuseManagement,
  str,
  write,
} from "./kit";
import { consoleTools } from "./console-tools";
import { serverTools } from "./server-tools";
import { personalTools } from "./personal-tools";

/**
 * **No business logic here**: every tool calls the `src/modules/**` service the console's actions call, so a
 * rule is enforced once. The channel's own rules:
 * 1. **Writes need `management:owner`**, enforced in `protocol.ts`. The one exception is `selfService`, whose
 * service scopes a member to their own rows. Destructive tools declare a confirm echo.
 * 2. **`management` itself cannot be granted or revoked here** (see {@link ELEVATION_REFUSAL}).
 * 3. **The demo's visitor writes nothing unless the tool says `demoMayUse`**: one shared demo serves
 * everybody. Refused at call time; the tool stays listed.
 * 4. **Arguments are parsed, never cast**: app ids and reasons go through the shared zod schemas.
 */

export { ELEVATION_REFUSAL };

export const adminToolset: McpToolset = [
  read(
    {
      name: "list_people",
      title: "List people",
      description:
        "List every identity the console knows, with their organization and live per-app grants. " +
        "Filter by organization with orgId, find one person with email, or search people by any " +
        "part of their name or address with query. This is the answer to 'who has access to what'.",
      inputSchema: {
        type: "object",
        properties: {
          orgId: { ...ORG_ID, description: "Only people in this organization (org_…, from list_organizations)." },
          email: { type: "string", description: "Only the identity with this exact email address (case-insensitive)." },
          query: {
            type: "string",
            description: "Only people whose name or email contains this text (case-insensitive), e.g. a surname or a domain.",
          },
          limit: LIMIT,
        },
        additionalProperties: false,
      },
    },
    async (_caller, args) => {
      const most = limit(args, 100, 500);
      const rows = await listIdentities(db, {
        orgId: optionalStr(args, "orgId"),
        email: optionalStr(args, "email"),
        query: optionalStr(args, "query"),
        limit: most + 1,
      });
      const answer = toolText(
        rows.slice(0, most).map((r) => ({
          id: r.id,
          email: r.email,
          name: r.name,
          status: r.status,
          org: { id: r.orgId, name: r.orgName, kind: r.orgKind },
          apps: r.apps,
          lastLoginAt: r.lastLoginAt,
        })),
      );
      if (rows.length <= most) return answer;
      // Beside the list, never in it: the list stays the array its readers parse.
      const more = `There are more people than these ${most}. ${most < 500 ? "Ask with a higher limit (at most 500), or narrow" : "Narrow"} the list with query.`;
      return { ...answer, content: [...answer.content, { type: "text", text: more }] };
    },
  ),

  read(
    {
      name: "get_person",
      title: "Get one person",
      description:
        "Get one identity in full: organization, status, sign-in history and live grants, and for an agent its " +
        "suite keys and machine clients (metadata only, never a secret). " +
        "Takes an identity id (idn_…) or an email address.",
      inputSchema: {
        type: "object",
        properties: { identityId: IDENTITY_ID },
        required: ["identityId"],
        additionalProperties: false,
      },
    },
    async (_caller, args) => {
      const id = await identityOf(str(args, "identityId"));
      const identity = await getIdentity(db, id);
      if (!identity) return toolError(`No identity ${id}.`);
      const grants = await grantsForIdentity(db, id);
      if (identity.kind !== "agent") return toolText({ ...identity, apps: grants });
      // Metadata only, never a secret. The expired tokens its machine client minted are left out.
      const [keys, clients] = await Promise.all([listMcpKeys(db, id), listAgentOAuthClients(db, id)]);
      return toolText({
        ...identity,
        apps: grants,
        keys: keys.filter((key) => key.resource === "suite" && !(keyExpired(key.expiresAt) && key.label.startsWith("OAuth · "))),
        oauthClients: clients,
      });
    },
  ),

  write(
    {
      name: "invite_person",
      title: "Invite people",
      description:
        "Bring one person or several into the suite in one call: give email, or emails for a list, and what they " +
        "can use, either as apps or as like (the same products as a person who is already here). Somebody new " +
        "gets an invitation that applies when they sign in as that address; somebody who already has an account " +
        "is given the products they lack, and nothing they hold is lowered or removed. Nothing is emailed unless " +
        "send is true: then each person gets one email that says who invited them and leads to sign-in, and " +
        "without it (or where the server has no mail sender, or a mail fails) the reply carries each new " +
        "person's link to hand over, shown once. A second invitation to an address replaces the open one. " +
        "people in the reply says what happened for each address.",
      inputSchema: {
        type: "object",
        properties: {
          email: { type: "string", description: "One address to invite; they must sign in as it." },
          emails: {
            type: "array",
            description: `More addresses, up to ${MAX_PEOPLE} in all, each given the same access.`,
            items: { type: "string" },
          },
          orgId: { ...ORG_ID, description: "The organization they will belong to (org_…); leave out for the company itself." },
          name: { type: "string", description: "The display name for email (optional; not used with emails)." },
          apps: {
            type: "array",
            description: "Apps given, each role in that app's own vocabulary.",
            items: {
              type: "object",
              properties: { app: APP_ID, role: ROLE },
              required: ["app", "role"],
              additionalProperties: false,
            },
          },
          like: {
            ...IDENTITY_ID,
            description:
              "Give the same products, at the same levels, as this person holds (idn_…, or their email address). Their level for Admin is never copied. An apps entry for the same app wins.",
          },
          send: {
            type: "boolean",
            description: "true emails each person. Leave out, or false, to get links and send nothing.",
          },
        },
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const raw = Array.isArray(args.apps) ? args.apps : [];
      const apps: Array<{ app: AppId; role: string }> = [];
      for (const entry of raw) {
        if (typeof entry !== "object" || entry === null) {
          throw new BadArgument("each apps entry must be an object with app and role.");
        }
        const record = entry as Record<string, unknown>;
        const target = app(record);
        const refusal = refuseManagement(target);
        if (refusal) return toolError(refusal);
        apps.push({ app: target, role: str(record, "role") });
      }
      const like = optionalStr(args, "like");
      const likeId = like && (await identityOf(like));
      if (likeId) {
        const model = await getIdentity(db, likeId);
        if (!model || model.kind !== "person") return toolError(`No person ${likeId} to copy access from.`);
        for (const level of await levelsLike(db, likeId, configuredApps())) {
          if (!apps.some((entry) => entry.app === level.app)) apps.push(level);
        }
      }

      const one = optionalStr(args, "email");
      const more = Array.isArray(args.emails) ? args.emails : [];
      if (more.some((entry) => typeof entry !== "string")) throw new BadArgument("emails must be a list of addresses.");
      const { people, unreadable } = parseAddresses([one, ...(more as string[])].filter(Boolean).join("\n"));
      if (unreadable.length > 0) throw new BadArgument(`Not an email address: ${unreadable.join(", ")}.`);
      if (people.length === 0) throw new BadArgument("Give email, or emails, with at least one address.");
      const name = optionalStr(args, "name");
      if (name && people.length === 1) people[0]!.name = name;

      // The shared demo never mails anybody: its visitor gets links.
      const send = args.send === true && !isDemoVisitor(caller);
      const inviter = send ? await getIdentity(db, caller.identityId) : null;
      const brought = await bringPeopleIn(
        db,
        { people, orgId: optionalStr(args, "orgId") ?? caller.orgId, apps, actorIdentityId: caller.identityId, send },
        send ? await invitationSenderFor(db, { name: inviter?.name ?? null, email: caller.email }) : null,
        (id) => SUITE_APPS.find((entry) => entry.id === id)?.name ?? id,
      );
      const links = brought.some((person) => person.url);
      return toolText({
        people: brought,
        note:
          (brought.some((person) => person.mail === "no_sender") ? `${MAIL_OFF_COPY} ` : "") +
          (args.send === true && !send ? "The demo sends no email. " : "") +
          (links
            ? "Hand each url to its person: it is shown once and cannot be recovered. A person accepts by signing in as that address."
            : "Nobody has a link to hand over."),
      });
    },
    // With `send` it emails people outside, so `suite-mcp/outside.ts` keeps that call for a person's yes. The
    // demo's visitor is never mailed for.
    { openWorld: true, demoMayUse: true },
  ),

  write(
    {
      name: "grant_app",
      title: "Grant an app",
      description:
        "Give a person access to a product, or change the role they already hold. The role is " +
        "the target app's own word and is never translated between apps. Access (in or out) " +
        "reaches the product on its next feed poll (under a minute). The role word does not " +
        "change an existing member's role; each product enforces its own, changed in the " +
        "product itself; for someone who hasn't signed in there yet, it becomes their role on " +
        "first sign-in. The exception is a product that follows this console's roles (Fennec " +
        "with its people managed here): there a change applies within a few minutes, or at once " +
        "at their next sign-in. The reply says which. check_access says whether they get in, and why not.",
      inputSchema: {
        type: "object",
        properties: {
          identityId: IDENTITY_ID,
          app: APP_ID,
          role: ROLE,
        },
        required: ["identityId", "app", "role"],
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const target = app(args);
      const refusal = refuseManagement(target);
      if (refusal) return toolError(refusal);

      const identityId = await identityOf(str(args, "identityId"));
      const result = await setAppRole(db, {
        identityId,
        app: target,
        role: str(args, "role"),
        actorIdentityId: caller.identityId,
      });
      if (result.outcome === "unchanged") return toolText(`Already ${target}:${str(args, "role")}.`);
      // On a role change too, so a pending invitation is replaced at the new role.
      const invitation = await inviteIntoProduct(db, identityId, target);
      if (result.outcome === "granted") await answerAsk(db, identityId, target);
      const scope = await roleScope(target);
      if (result.outcome === "role_changed") {
        if (scope.follows) {
          return toolText(
            `${target}: ${result.previousRole} → ${str(args, "role")}. ${scope.text} ` +
              `Invitation: ${describeInvitation(invitation)}`,
          );
        }
        // A role change moves nothing for an existing member: the product enforces its own `users.role`.
        return toolText(
          `${target}: ${result.previousRole} → ${str(args, "role")} in the console's record. ` +
            `This does not change an existing member's role: change it in the product itself; ` +
            `for someone who hasn't signed in yet, it becomes their role on first sign-in. ` +
            `Invitation: ${describeInvitation(invitation)}`,
        );
      }
      return toolText(
        `Granted ${target}:${str(args, "role")}. Access is live on the product's next poll; ` +
          (scope.follows
            ? `${scope.text} `
            : `the role becomes theirs on first sign-in, and never changes an existing member's role. `) +
          `Invitation: ${describeInvitation(invitation)}`,
      );
    },
    { openWorld: true, demoMayUse: true },
  ),

  destructiveWrite(
    {
      name: "revoke_app",
      title: "Revoke an app",
      description:
        "Withdraw a person's access to a product. The grant is marked revoked, never deleted; " +
        "the history is the audit trail, and the products read the revocation from the feed.",
      inputSchema: {
        type: "object",
        properties: {
          identityId: IDENTITY_ID,
          app: APP_ID,
          reason: {
            type: "string",
            description: "Why, e.g. offboarded, role_changed, identity_suspended.",
          },
        },
        required: ["identityId", "app"],
        additionalProperties: false,
      },
    },
    { arg: "identityId" },
    async (caller, args) => {
      const target = app(args);
      const refusal = refuseManagement(target);
      if (refusal) return toolError(refusal);

      const reasonRaw = optionalStr(args, "reason") ?? "offboarded";
      const reason = revocationReasonSchema.safeParse(reasonRaw);
      if (!reason.success) {
        return toolError(
          `reason must be one of ${revocationReasonSchema.options.join(", ")}.`,
        );
      }
      await revokeApp(db, {
        identityId: await identityOf(str(args, "identityId")),
        app: target,
        reason: reason.data,
        actorIdentityId: caller.identityId,
      });
      return toolText(`Revoked ${target}. The product drops them on its next feed poll.`);
    },
  ),

  destructiveWrite(
    {
      name: "set_person_status",
      title: "Suspend or reinstate a person",
      description:
        "Suspending revokes every app the person holds and drops their sessions (the whole-suite " +
        "off-boarding action). Reinstating restores the identity but not the grants; re-grant those " +
        "deliberately.",
      inputSchema: {
        type: "object",
        properties: {
          identityId: IDENTITY_ID,
          status: {
            type: "string",
            enum: ["active", "suspended"],
            description: "suspended to off-board them from every app, active to reinstate the identity.",
          },
        },
        required: ["identityId", "status"],
        additionalProperties: false,
      },
    },
    // Reinstating takes nothing away, so only a suspension asks for the echo.
    {
      arg: "identityId",
      expect: (args) =>
        args.status === "suspended" && args.identityId !== undefined ? String(args.identityId) : null,
    },
    async (caller, args) => {
      const status = str(args, "status");
      if (status !== "active" && status !== "suspended") {
        return toolError("status must be active or suspended.");
      }
      const result = await setIdentityStatus(
        db,
        await identityOf(str(args, "identityId")),
        status,
        caller.identityId,
      );
      return toolText(
        status === "suspended"
          ? `Suspended. Revoked: ${result.revokedApps.join(", ") || "no live grants"}.`
          : "Reinstated. Grants are not restored: re-grant what they should hold.",
      );
    },
  ),

  read(
    {
      name: "list_invitations",
      title: "List pending invitations",
      description: "List invitations not yet accepted, revoked or expired. Filter by organization.",
      inputSchema: {
        type: "object",
        properties: { orgId: ORG_ID },
        additionalProperties: false,
      },
    },
    async (_caller, args) => toolText(await listPendingInvitations(db, optionalStr(args, "orgId"))),
  ),

  destructiveWrite(
    {
      name: "revoke_invitation",
      title: "Revoke an invitation",
      description: "Kill a pending invitation. An already-accepted one is refused: revoke the grants instead.",
      inputSchema: {
        type: "object",
        properties: { invitationId: { type: "string", description: "Invitation id, from list_invitations." } },
        required: ["invitationId"],
        additionalProperties: false,
      },
    },
    { arg: "invitationId" },
    async (caller, args) => {
      await revokeInvitation(db, str(args, "invitationId"), caller.identityId);
      return toolText("Invitation revoked. The link no longer works.");
    },
  ),

  read(
    {
      name: "list_organizations",
      title: "List organizations",
      description:
        "Every organization with its kind (home or client), status, domain mapping and counts. " +
        "Exactly one organization is the home org, and only it may hold Fennec or Admin.",
      inputSchema: NO_ARGS,
    },
    async () => toolText(await listOrgs(db)),
  ),

  read(
    {
      name: "list_mcp_keys",
      title: "List MCP keys",
      description:
        "List console MCP keys: your own (active and revoked) for a management:member, every " +
        "live key in the estate with its owner for a management:owner (the same view as the " +
        "console's MCP page). Metadata only, never the key. The id is what revoke_mcp_key takes; " +
        "thisConnection marks the key this call is made with.",
      inputSchema: NO_ARGS,
    },
    async (caller) => {
      const rows =
        caller.role === "owner" ? await listAllMcpKeys(db) : await listMcpKeys(db, caller.identityId);
      return toolText(rows.map((k) => ({ ...k, thisConnection: k.id === caller.keyId || undefined })));
    },
  ),

  destructiveWrite(
    {
      name: "revoke_mcp_key",
      title: "Revoke an MCP key",
      description:
        "Revoke a console MCP key (mck_…). Your own key always; anyone's if you hold " +
        "management:owner. Revoking the key this call is made with ends this session's access.",
      inputSchema: {
        type: "object",
        properties: { keyId: { type: "string", description: "MCP key id (mck_…), from list_mcp_keys." } },
        required: ["keyId"],
        additionalProperties: false,
      },
    },
    { arg: "keyId" },
    async (caller, args) => {
      const revoked = await revokeMcpKey(db, {
        id: str(args, "keyId"),
        actorIdentityId: caller.identityId,
        // An owner may revoke anyone's key, a member only their own.
        ownerIdentityId: caller.role === "owner" ? undefined : caller.identityId,
      });
      if (!revoked) return toolError("No live key with that id that you may revoke.");
      return toolText("Key revoked. A client presenting it is refused on its next call.");
    },
    { selfService: true },
  ),

  read(
    {
      name: "list_event_subscriptions",
      title: "List event subscriptions",
      description:
        "The URLs the suite event router delivers to: name, URL, which event types (empty means all), " +
        "enabled, and how the last delivery to each ended. Never the signing secret. Event types: " + SUITE_EVENT_TYPES.join(", ") + ".",
      inputSchema: NO_ARGS,
    },
    async () => {
      const [subscriptions, last] = await Promise.all([listSubscriptions(db), lastDeliveries(db)]);
      return toolText(subscriptions.map((row) => ({ ...row, lastDelivery: last.get(row.id) ?? null })));
    },
  ),

  write(
    {
      name: "create_event_subscription",
      title: "Subscribe a URL to suite events",
      description:
        "Deliver suite events (a lead created, a deal moved stage, a meeting ended, a document completed) " +
        "to an https URL, each POST signed with an HMAC the receiver checks. " +
        "Events carry ids, never record contents; the receiver reads the record through the product's own MCP server. " +
        "If no secret is given one is generated and returned ONCE in this result: store it where the receiver can read it, it cannot be shown again.",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "A label for the console, e.g. \"sales agent\"." },
          url: { type: "string", description: "https URL that accepts a JSON POST. Private and internal addresses are refused." },
          types: {
            type: "array",
            items: { type: "string", enum: [...SUITE_EVENT_TYPES] },
            description: "Event types to receive. Omit or leave empty for every type.",
          },
          secret: { type: "string", description: "Optional signing secret, 16+ characters. Omit to have one generated." },
        },
        required: ["name", "url"],
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const typesArg = args.types;
      if (typesArg !== undefined && !(Array.isArray(typesArg) && typesArg.every((t) => typeof t === "string"))) {
        throw new BadArgument("types must be an array of event type names.");
      }
      const created = await createSubscription(db, {
        name: str(args, "name"),
        url: str(args, "url"),
        types: typesArg as string[] | undefined,
        secret: optionalStr(args, "secret"),
        actorIdentityId: caller.identityId,
      });
      return toolText({
        subscription: created.subscription,
        ...(created.generated ? { secret: created.secret, secretNote: "Shown once. Store it now." } : {}),
      });
    },
    { openWorld: true },
  ),

  destructiveWrite(
    {
      name: "delete_event_subscription",
      title: "Delete an event subscription",
      description: "Stop delivering to a subscription and drop its delivery log. Events already delivered are not recalled.",
      inputSchema: {
        type: "object",
        properties: { subscriptionId: { type: "string", description: "Subscription id (esb_…), from list_event_subscriptions." } },
        required: ["subscriptionId"],
        additionalProperties: false,
      },
    },
    { arg: "subscriptionId" },
    async (caller, args) => {
      const gone = await deleteSubscription(db, str(args, "subscriptionId"), caller.identityId);
      if (!gone) return toolError("not_found: no subscription with that id.");
      return toolText("Subscription deleted. Nothing more is sent to its URL.");
    },
  ),

  read(
    {
      name: "suite_setup",
      title: "Suite setup",
      description:
        "What is configured and what is missing for each installed product (AI, email, calls, sign-in, links), what each missing thing turns off, and the exact fix. Secret-free.",
      inputSchema: NO_ARGS,
    },
    async () => toolText(await readSetup()),
  ),

  ...consoleTools,
  ...serverTools,
  ...personalTools,
];
