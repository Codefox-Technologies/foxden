import { readSetup } from "@/modules/setup/service";
import { revocationReasonSchema, type AppId } from "@codefox/shared/contracts/events.ts";
import { db } from "@/db/client";
import { listAudit } from "@/modules/audit/service";
import {
  grantsForIdentity,
  listGrants,
  revokeApp,
  setAppRole,
} from "@/modules/grants/service";
import {
  getIdentity,
  listIdentities,
  moveIdentityToOrg,
  setIdentityStatus,
} from "@/modules/identities/service";
import {
  createInvitation,
  listPendingInvitations,
  revokeInvitation,
} from "@/modules/invitations/service";
import { createOrg, getOrg, listOrgs, setOrgStatus, suiteCounts, updateOrg } from "@/modules/orgs/service";
import { IdentityRefused } from "@/modules/identities/service";
import { describeInvitation, inviteIntoProduct } from "@/modules/provision/service";
import { roleScope } from "@/modules/mirror/service";
import { keyExpired, listAllMcpKeys, listMcpKeys, revokeMcpKey } from "@/modules/mcp-keys/service";
import { listAgentOAuthClients } from "@/modules/mcp-oauth/service";
import { listInstallCodes, revokeInstallCode } from "@/modules/cli-artifacts/service";
import { writeAudit } from "@/modules/audit/service";
import {
  createSubscription,
  deleteSubscription,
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
  idList,
  limit,
  optionalBool,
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
 * The console's surface, as MCP tools.
 *
 * **No business logic lives here.** Every tool is a thin adapter over the same
 * `src/modules/**` service the console's server actions call, with the same
 * arguments and the same actor. That is not tidiness — it is what makes the
 * invariants hold on this path for free: a client org cannot be granted Fennec
 * through MCP because `grantApp` refuses it, not because a rule was
 * re-implemented here and might drift from the one the console enforces.
 *
 * Three rules this layer owns, because they are true of the channel rather than
 * of any one operation:
 *
 *  1. **Writes need `management:owner`** — enforced in `protocol.ts`, uniformly,
 *     rather than per-tool where one omission is a silent hole.
 *     The one exception is `selfService` (revoke_mcp_key), whose service
 *     scopes a member to their own rows exactly as the console does.
 *  1b. **Destructive tools declare a confirm echo** — `destructiveWrite`
 *     requires one, and `protocol.ts` checks it before anything else runs.
 *  2. **`management` itself cannot be granted or revoked here** (see
 *     {@link ELEVATION_REFUSAL}). Everything else about a person is fair game.
 *  2b. **The playground's demo visitor writes nothing unless the tool says
 *     the demo may** (`demoMayUse`). One shared demo serves every visitor, so
 *     every write refuses them by default: people's status, keys, organizations,
 *     event subscriptions, and everything the console's forms keep off
 *     (`isDemoVisitor`). Only additive exploration that takes nothing from
 *     anyone opts in. Refused at call time; the tool and its parameters stay as
 *     they are.
 *  3. **Arguments are parsed, never cast.** App ids and revocation reasons go
 *     through the shared zod schemas, exactly as the console's actions do — a
 *     model that invents an app name gets a refusal it can read, not a database
 *     error.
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
      const rows = await listIdentities(db, {
        orgId: optionalStr(args, "orgId"),
        email: optionalStr(args, "email"),
        query: optionalStr(args, "query"),
        limit: limit(args, 100, 500),
      });
      return toolText(
        rows.map((r) => ({
          id: r.id,
          email: r.email,
          name: r.name,
          status: r.status,
          org: { id: r.orgId, name: r.orgName, kind: r.orgKind },
          apps: r.apps,
          lastLoginAt: r.lastLoginAt,
        })),
      );
    },
  ),

  read(
    {
      name: "get_person",
      title: "Get one person",
      description:
        "Get one identity in full: organization, status, sign-in history and live grants, and for an agent its " +
        "suite keys and machine clients (metadata only, never a secret). " +
        "Takes an identity id (idn_…); list_people with email finds one by address.",
      inputSchema: {
        type: "object",
        properties: { identityId: IDENTITY_ID },
        required: ["identityId"],
        additionalProperties: false,
      },
    },
    async (_caller, args) => {
      const id = str(args, "identityId");
      const identity = await getIdentity(db, id);
      if (!identity) return toolError(`No identity ${id}.`);
      const grants = await grantsForIdentity(db, id);
      if (identity.kind !== "agent") return toolText({ ...identity, apps: grants });
      // An agent's record also holds what it connects with (its People record): its suite keys, metadata only,
      // leaving out the expired tokens its machine client minted, and its machine clients, never a secret.
      const [keys, clients] = await Promise.all([listMcpKeys(db, id), listAgentOAuthClients(db, id)]);
      return toolText({
        ...identity,
        apps: grants,
        keys: keys.filter((key) => key.resource === "suite" && !(keyExpired(key.expiresAt) && key.label.startsWith("OAuth · "))),
        oauthClients: clients,
      });
    },
  ),

  read(
    {
      name: "list_grants",
      title: "List access grants",
      description:
        "List live per-app access across the suite, newest first. Filter by app or organization. " +
        "A grant is what a product reads on its next feed poll.",
      inputSchema: {
        type: "object",
        properties: {
          app: APP_ID,
          orgId: ORG_ID,
          limit: LIMIT,
        },
        additionalProperties: false,
      },
    },
    async (_caller, args) => {
      const filterApp = args.app === undefined ? undefined : app(args);
      return toolText(
        await listGrants(db, {
          app: filterApp,
          orgId: optionalStr(args, "orgId"),
          limit: limit(args, 100, 500),
        }),
      );
    },
  ),

  write(
    {
      name: "invite_person",
      title: "Invite a person",
      description:
        "Create an invitation to the suite for an email address, optionally pre-granting apps that apply " +
        "when they accept. Returns a URL to send them. This service sends no email by design, " +
        "so you deliver the link however you already talk to that person. A second invitation " +
        "to the same address replaces the open one (the reply says so); an address that " +
        "already has an account is refused, since its access is changed with grant_app.",
      inputSchema: {
        type: "object",
        properties: {
          email: { type: "string", description: "The address the invitation is for; they must sign in as it." },
          orgId: { ...ORG_ID, description: "The organization they will belong to (org_…, from list_organizations)." },
          name: { type: "string", description: "Their display name (optional)." },
          apps: {
            type: "array",
            description: "Apps granted on acceptance, each role in that app's own vocabulary.",
            items: {
              type: "object",
              properties: { app: APP_ID, role: ROLE },
              required: ["app", "role"],
              additionalProperties: false,
            },
          },
        },
        required: ["email", "orgId"],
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

      const invitation = await createInvitation(db, {
        email: str(args, "email"),
        orgId: str(args, "orgId"),
        name: optionalStr(args, "name") ?? null,
        apps,
        actorIdentityId: caller.identityId,
      });
      return toolText({
        ...invitation,
        note:
          "Send this URL to the invitee. It is shown once and cannot be recovered; a lost " +
          "link is re-issued, not looked up. Acceptance happens by signing in as that address." +
          (invitation.replaced.length > 0
            ? " This replaces the earlier open invitation to the same address; its link no longer works."
            : ""),
      });
    },
    // It mints a link and sends nothing, and the console's Invite form is open to the demo too.
    { demoMayUse: true },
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
        "at their next sign-in. The reply says which.",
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

      const result = await setAppRole(db, {
        identityId: str(args, "identityId"),
        app: target,
        role: str(args, "role"),
        actorIdentityId: caller.identityId,
      });
      if (result.outcome === "unchanged") return toolText(`Already ${target}:${str(args, "role")}.`);
      // On a role change too, so a pending invitation is replaced at the new
      // role (see `setAppRoleAction`).
      const invitation = await inviteIntoProduct(db, str(args, "identityId"), target);
      const scope = await roleScope(target);
      if (result.outcome === "role_changed") {
        if (scope.follows) {
          return toolText(
            `${target}: ${result.previousRole} → ${str(args, "role")}. ${scope.text} ` +
              `Invitation: ${describeInvitation(invitation)}`,
          );
        }
        // A role change moves nothing for an existing member: the product
        // enforces its own `users.role`. Saying "live on the next poll" here
        // was false.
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
    // It pushes an invitation into the target product (inviteIntoProduct). The demo shows product access, and
    // the console's level control is open to its visitor, so this is the exploration the demo offers.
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
        identityId: str(args, "identityId"),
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
        str(args, "identityId"),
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

  write(
    {
      name: "move_person_to_org",
      title: "Move a person to another organization",
      description:
        "An identity belongs to exactly one organization. Moving revokes every grant first, " +
        "because what an app means differs per org; re-grant afterwards.",
      inputSchema: {
        type: "object",
        properties: { identityId: IDENTITY_ID, orgId: { ...ORG_ID, description: "The organization to move them to (org_…, from list_organizations)." } },
        required: ["identityId", "orgId"],
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      await moveIdentityToOrg(db, str(args, "identityId"), str(args, "orgId"), caller.identityId);
      return toolText("Moved. Every grant was revoked in the process. Re-grant what applies.");
    },
  ),

  destructiveWrite(
    {
      name: "suspend_people",
      title: "Suspend several people",
      description:
        "Suspend a set of identities in one call (the incident gesture). Each suspension revokes " +
        "every app that person holds and drops their sessions. Runs one at a time and does not " +
        "stop at a refusal: the result says which were suspended and which were refused. There " +
        "is no bulk reinstate; restore people one at a time with set_person_status.",
      inputSchema: {
        type: "object",
        properties: {
          identityIds: { type: "array", items: { type: "string" }, description: "Identity ids (idn_…)." },
        },
        required: ["identityIds"],
        additionalProperties: false,
      },
    },
    {
      arg: "identityIds",
      describe: 'Repeat the number of people as "N people" (e.g. "3 people") to confirm this irreversible action.',
      expect: (args) =>
        Array.isArray(args.identityIds) && args.identityIds.length > 0
          ? `${new Set(args.identityIds.map((v) => (typeof v === "string" ? v.trim() : v))).size} people`
          : null,
    },
    async (caller, args) => {
      const ids = idList(args, "identityIds");
      let revoked = 0;
      const suspended: string[] = [];
      const refused: string[] = [];
      for (const id of ids) {
        try {
          const result = await setIdentityStatus(db, id, "suspended", caller.identityId);
          revoked += result.revokedApps.length;
          suspended.push(id);
        } catch (error) {
          if (!(error instanceof IdentityRefused)) throw error;
          refused.push(`${id}: ${error.message}`);
        }
      }
      return toolText({
        summary: `Suspended ${suspended.length} of ${ids.length}. Revoked ${revoked} grant${revoked === 1 ? "" : "s"}.`,
        suspended,
        refused,
      });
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
      name: "get_organization",
      title: "Get one organization",
      inputSchema: {
        type: "object",
        properties: { orgId: ORG_ID },
        required: ["orgId"],
        additionalProperties: false,
      },
      description: "Get one organization in full, including its per-app enablement.",
    },
    async (_caller, args) => {
      const id = str(args, "orgId");
      const org = await getOrg(db, id);
      return org ? toolText(org) : toolError(`No organization ${id}.`);
    },
  ),

  write(
    {
      name: "create_organization",
      title: "Create a client organization",
      description:
        "Create a client organization. There is no path here that creates a home org: exactly " +
        "one exists and the database enforces it. autoProvision defaults to false: a domain " +
        "mapping says where an address belongs, not that it may get in.",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "The organization's display name." },
          slug: { type: "string", description: "Becomes the id, org_<slug>." },
          domain: { type: "string", description: "Email domain whose addresses belong to it, e.g. example.com (optional)." },
          autoProvision: {
            type: "boolean",
            description: "Whether a new address on that domain may get in without an invitation (default false).",
          },
        },
        required: ["name", "slug"],
        additionalProperties: false,
      },
    },
    async (caller, args) =>
      toolText(
        await createOrg(db, {
          name: str(args, "name"),
          slug: str(args, "slug"),
          domain: optionalStr(args, "domain") ?? null,
          autoProvision: optionalBool(args, "autoProvision"),
          actorIdentityId: caller.identityId,
        }),
      ),
  ),

  write(
    {
      name: "update_organization",
      title: "Update an organization",
      description: "Change name, domain mapping or auto-provisioning. Only the fields you pass change.",
      inputSchema: {
        type: "object",
        properties: {
          orgId: ORG_ID,
          name: { type: "string", description: "A new display name." },
          domain: { type: "string", description: "A new email domain mapping; an empty string removes it." },
          autoProvision: {
            type: "boolean",
            description: "Whether a new address on the domain may get in without an invitation.",
          },
        },
        required: ["orgId"],
        additionalProperties: false,
      },
    },
    async (caller, args) =>
      toolText(
        await updateOrg(db, str(args, "orgId"), {
          name: optionalStr(args, "name"),
          domain: args.domain === undefined ? undefined : (optionalStr(args, "domain") ?? null),
          autoProvision: optionalBool(args, "autoProvision"),
          actorIdentityId: caller.identityId,
        }),
      ),
  ),

  destructiveWrite(
    {
      name: "set_organization_status",
      title: "Suspend or offboard an organization",
      description:
        "Suspending or offboarding revokes every grant held by everyone in it. The home " +
        "organization cannot be suspended: that would lock everyone out of this console.",
      inputSchema: {
        type: "object",
        properties: {
          orgId: ORG_ID,
          status: {
            type: "string",
            enum: ["active", "suspended", "offboarded"],
            description: "suspended or offboarded revokes everyone's grants; active reinstates it, without restoring them.",
          },
        },
        required: ["orgId", "status"],
        additionalProperties: false,
      },
    },
    {
      arg: "orgId",
      expect: (args) =>
        args.status !== "active" && args.orgId !== undefined ? String(args.orgId) : null,
    },
    async (caller, args) => {
      const status = str(args, "status");
      if (status !== "active" && status !== "suspended" && status !== "offboarded") {
        return toolError("status must be active, suspended or offboarded.");
      }
      await setOrgStatus(db, str(args, "orgId"), status, caller.identityId);
      return toolText(`Organization is now ${status}.`);
    },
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

  read(
    {
      name: "list_install_codes",
      title: "List CLI install codes",
      description:
        "List foxden CLI install codes, newest first, with their organization, uses, expiry and " +
        "whether they are revoked. Never the code itself; it is not stored. The id is what " +
        "revoke_install_code takes.",
      inputSchema: {
        type: "object",
        properties: { orgId: { ...ORG_ID, description: "Only codes minted for this organization." } },
        additionalProperties: false,
      },
    },
    async (_caller, args) => toolText(await listInstallCodes(db, optionalStr(args, "orgId"))),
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
        // The console's rule, verbatim: an owner may revoke anyone's key, a
        // member only their own.
        ownerIdentityId: caller.role === "owner" ? undefined : caller.identityId,
      });
      if (!revoked) return toolError("No live key with that id that you may revoke.");
      return toolText("Key revoked. A client presenting it is refused on its next call.");
    },
    { selfService: true },
  ),

  destructiveWrite(
    {
      name: "revoke_install_code",
      title: "Revoke a CLI install code",
      description:
        "Revoke a foxden CLI install code so any download using it gets a 401. The code row is " +
        "kept, marked revoked. Minting codes stays in the console.",
      inputSchema: {
        type: "object",
        properties: { installCodeId: { type: "string", description: "Install code id, from list_install_codes." } },
        required: ["installCodeId"],
        additionalProperties: false,
      },
    },
    { arg: "installCodeId" },
    async (caller, args) => {
      const id = str(args, "installCodeId");
      const revoked = await revokeInstallCode(db, id);
      if (!revoked) return toolError("That code is already revoked, or does not exist.");
      await writeAudit(db, {
        actorIdentityId: caller.identityId,
        action: "install_code.revoked",
        entityType: "cli_install_code",
        entityId: id,
      });
      return toolText("Install code revoked. Any download using it now gets a 401.");
    },
  ),

  read(
    {
      name: "list_event_subscriptions",
      title: "List event subscriptions",
      description:
        "The URLs the suite event router delivers to: name, URL, which event types (empty means all), " +
        "enabled. Never the signing secret. Event types: " + SUITE_EVENT_TYPES.join(", ") + ".",
      inputSchema: NO_ARGS,
    },
    async () => toolText(await listSubscriptions(db)),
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
      name: "suite_overview",
      title: "Suite overview",
      description: "The dashboard's counts: organizations, identities, live grants.",
      inputSchema: NO_ARGS,
    },
    async () => toolText(await suiteCounts(db)),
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

  read(
    {
      name: "read_audit",
      title: "Read the audit log",
      description:
        "Read the audit log: who changed what, newest first. Filter to one entity with entityType + entityId " +
        "(e.g. identity + idn_…) to get that person's whole history.",
      inputSchema: {
        type: "object",
        properties: {
          entityType: {
            type: "string",
            description: "The kind of thing to filter to, e.g. identity, org, app_grant, invitation, cli_install_code.",
          },
          entityId: { type: "string", description: "Its id (idn_…, org_…), with entityType." },
          limit: LIMIT,
        },
        additionalProperties: false,
      },
    },
    async (_caller, args) =>
      toolText(
        await listAudit(db, {
          entityType: optionalStr(args, "entityType"),
          entityId: optionalStr(args, "entityId"),
          limit: limit(args, 50, 500),
        }),
      ),
  ),
  ...consoleTools,
  ...serverTools,
  ...personalTools,
];

export { BadArgument };
