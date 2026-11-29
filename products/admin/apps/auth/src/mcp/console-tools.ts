import { eq } from "drizzle-orm";
import { appIdSchema, type AppId } from "@codefox/shared/contracts/events.ts";
import { fileToolResult } from "@codefox/shared/mcp/file-result.ts";
import { withUntrustedNote } from "@codefox/shared/mcp/tool-kit.ts";
import { configuredProviders, entraDirectoryConfig, env, googleDirectoryConfig, llmGatewayEnabled, llmGatewayKillSwitch, providerEnvKeys } from "@/config/env";
import { db } from "@/db/client";
import { directoryRules, mcpDirectives } from "@/db/schema";
import { configuredApps, installedProducts } from "@/lib/configured-apps";
import { CONSOLE_APP_IDS } from "@/lib/console-apps";
import { pageAt } from "@/lib/keyset";
import { loadBusinessWeek, loadOverviewNumbers } from "@/lib/overview";
import { readServerResources } from "@/lib/server-resources";
import { TOOL_CATEGORIES, type ToolCategory } from "@/lib/tool-categories";
import { loadTierRows } from "@/app/(console)/usage/app-routing";
import { eventSourceInstalled } from "@/app/(console)/events/labels";
import { standingRules } from "@/app/(console)/mcp/controls/standing";
import { getOrgBrand, getHomeLogo, logoUrl, saveOrgBrand } from "@/modules/brand/service";
import {
  addRule,
  applyDirectorySync,
  deleteRule,
  disconnectDirectory,
  listRules,
  liveConnections,
  previewDirectorySync,
} from "@/modules/directory/service";
import { recentEvents } from "@/modules/feed/service";
import { accessHeardByApp } from "@/modules/feed/sync";
import { ownersBehind } from "@/modules/grants/service";
import { ownersTakeProducts, PersonAccessPartlySaved, savePersonAccess } from "@/modules/grants/person-access";
import { createAgentIdentity, recentLogins } from "@/modules/identities/service";
import { AUDIO_ROUTE_MAX_OUTPUT_TOKENS, isAudioTier } from "@/modules/llm/audio-routing";
import { EVALUATION_REQUIRED, listEvaluatedModels, markModelEvaluated, unmarkModelEvaluated } from "@/modules/llm/evaluated";
import { listProviderKeys, loadStoredProviderKeys, removeProviderKey } from "@/modules/llm/keys";
import { resolveAppLimits, upsertAppLimits } from "@/modules/llm/limits";
import { clearRoutingPolicy, listRoutingPolicy, upsertRoutingPolicy } from "@/modules/llm/policy";
import { usageByApp, usageByDay, usageByModel, usageByProvider, usageTotals } from "@/modules/llm/queries";
import { loadSuiteReadiness } from "@/modules/llm/readiness";
import { routeChatTier } from "@/modules/llm/route-tier";
import { PROVIDERS, type ProviderId } from "@/modules/llm/providers";
import {
  NOTE_MAX,
  NOTE_STATES,
  PERIODS,
  callById,
  callNeighbours,
  callPeople,
  categoryCounts,
  failureGroups,
  failureNote,
  isNoteState,
  pageCalls,
  peopleUsage,
  sameErrorElsewhere,
  saveFailureNote,
  standing,
  toolCounts,
  toolRecord,
  type CallFilters,
  type Period,
} from "@/modules/mcp-events/insights";
import { listRecentDirectives, publishDirective, resolveCallers } from "@/modules/mcp-events/service";
import { deleteAgentOAuthClient } from "@/modules/mcp-oauth/service";
import { readProductRoles } from "@/modules/mirror/product-roles";
import { isMirroredApp, readAppMirror } from "@/modules/mirror/service";
import { nameWorkspace } from "@/modules/orgs/name-workspace";
import { getOrg, listOrgs, setSuiteRunWithoutAsking, suiteRunWithoutAsking } from "@/modules/orgs/service";
import { activityPeople, pageActivityLog } from "@/modules/product-activity/service";
import { describeInvitation, inviteIntoProduct } from "@/modules/provision/service";
import { backupsView } from "@/modules/server-control/readers";
import { controlConfig, rememberedControlRead } from "@/modules/server-control/client";
import { readSetup, setupProblemCount } from "@/modules/setup/service";
import { setSignInChoices, signInChoices, signInSetup } from "@/modules/signin/doors";
import { listSubscriptions, receivedLastDay, recentDeliveries, setSubscriptionEnabled } from "@/modules/suite-events/service";
import { listAllSchedules, setScheduleStatus } from "@/modules/suite-schedules/service";
import { toolError, toolText, type McpToolset } from "./protocol";
import {
  APP_ID,
  BadArgument,
  IDENTITY_ID,
  NO_ARGS,
  ORG_ID,
  app,
  base64Arg,
  destructiveWrite,
  limit,
  optionalBool,
  optionalInt,
  optionalNumber,
  optionalStr,
  ownerRead,
  read,
  refuseManagement,
  str,
  write,
} from "./kit";

/**
 * The console's Workspace side as MCP tools (MCP parity: everything a screen does, a tool does):
 * People and product access beyond the first tools, agents and their credentials, Company, Sign-in and the
 * directory, AI, Assistants, events, the activity log, the access feed, CLI codes and Home. Each tool is a thin
 * adapter over the same `src/modules/**` function the page or server action calls, with the same actor, so every
 * rule holds on this path for free (`tools.ts` says why).
 *
 * Two lines this file holds on top of `tools.ts`'s:
 *
 *  - **No tool accepts or returns a credential** (packages/shared/src/mcp/AGENTS.md): a tool's arguments and
 *    answer live in the agent's transcript. Pasting a vendor key, minting an agent's key or machine client and
 *    minting a CLI install code stay a person's act in the console; the tools here read whether a key is set, list
 *    keys and clients by metadata, and revoke or remove them, and say where a person sets or copies the secret.
 *  - **Nothing here reaches a management grant.** A directory rule that would grant Admin itself, a sync that would
 *    apply one, and a level for Admin in a person's access are refused with the elevation guard's words.
 */

/** This deployment's public origin, for a link a person opens in the browser. */
const origin = () => env().APP_ORIGIN.replace(/\/+$/, "");

/** Admin manages one company: the home organization, as the directory page and Company read it. */
async function homeOrg() {
  const orgs = await listOrgs(db);
  return orgs.find((o) => o.id === env().HOME_ORG_ID) ?? orgs.find((o) => o.kind === "home") ?? null;
}

/** A keyset cursor pair (`before` for older rows, `after` for newer), as the log pages take them in their address. */
const CURSOR = {
  before: { type: "string", description: "A page cursor from the last answer's older field: the page of older rows." },
  after: { type: "string", description: "A page cursor from the last answer's newer field: the page of newer rows." },
} as const;
const at = (args: Record<string, unknown>) => pageAt({ before: optionalStr(args, "before"), after: optionalStr(args, "after") });

/** Maps the console's caller lookup (`resolveCallers`) answers with, as a plain object a model can read. */
const plain = <V>(map: Map<string, V>) => Object.fromEntries(map);

const CHAT_TIERS = ["fast", "best", "realtime", "decide"] as const;
const AUDIO_TIERS = ["transcribe", "speak"] as const;
const PERIOD = {
  type: "string",
  enum: Object.keys(PERIODS),
  description: "How far back: 24h, 7d or 30d (default 7d), as the Assistants pages offer.",
} as const;
const period = (args: Record<string, unknown>): Period => {
  const raw = optionalStr(args, "period") ?? "7d";
  if (!(raw in PERIODS)) throw new BadArgument("period must be 24h, 7d or 30d.");
  return raw as Period;
};
const STATUS = {
  type: "string",
  enum: ["succeeded", "failed", "refused"],
  description: "Only calls that ended this way.",
} as const;

/** The Assistants pages' filters, read from the arguments as the pages read them from the address. */
function callFilters(args: Record<string, unknown>): CallFilters {
  const appArg = args.app === undefined ? undefined : app(args);
  const status = optionalStr(args, "status");
  if (status && status !== "succeeded" && status !== "failed" && status !== "refused") {
    throw new BadArgument("status must be succeeded, failed or refused.");
  }
  const category = optionalStr(args, "category");
  if (category && !(TOOL_CATEGORIES as readonly string[]).includes(category)) {
    throw new BadArgument(`category must be one of ${TOOL_CATEGORIES.join(", ")}.`);
  }
  return {
    app: appArg,
    person: optionalStr(args, "person"),
    identityRef: optionalStr(args, "identityRef"),
    tool: optionalStr(args, "tool"),
    category: category as ToolCategory | undefined,
    status: status as CallFilters["status"],
    sinceHours: PERIODS[period(args)],
  };
}

/** A parameter that names one product of this suite. */
const PRODUCT_ID = { ...APP_ID, description: "The product's app id (recall is Arctic, communications is Culpeo)." } as const;

export const consoleTools: McpToolset = [
  // ---------------------------------------------------------------- People and product access

  read(
    {
      name: "read_product_roles",
      title: "Read each product's own role for a person",
      description:
        "What each product's own record says a person's role is there, beside the level this console holds for " +
        "them (People, a person's drawer). null for a product means unknown: unreachable, or no linked account yet. " +
        "scopes names the products that follow this console's role, with what that means.",
      inputSchema: {
        type: "object",
        properties: { identityId: IDENTITY_ID },
        required: ["identityId"],
        additionalProperties: false,
      },
    },
    async (_caller, args) => toolText(await readProductRoles(db, str(args, "identityId"))),
  ),

  destructiveWrite(
    {
      name: "save_person_access",
      title: "Save a person's product access",
      description:
        "Save a person's level in several products at once, the People record's one Save: levels maps each app id " +
        "to a role in that product's own words, or to an empty string for No access. Only what differs from what " +
        "they hold changes, each through grant_app's and revoke_app's own rules, and each product is told to expect " +
        "them. A refusal stops the save and says what was saved before it. Admin's own level is not changed here.",
      inputSchema: {
        type: "object",
        properties: {
          identityId: IDENTITY_ID,
          levels: {
            type: "object",
            description:
              "App id to role, e.g. { \"fennec\": \"member\", \"recall\": \"\" }. An empty string takes the product away.",
            additionalProperties: { type: "string" },
          },
        },
        required: ["identityId", "levels"],
        additionalProperties: false,
      },
    },
    // Only a save that takes a product away asks for the echo.
    {
      arg: "identityId",
      expect: (args) => {
        const levels = args.levels;
        const takes =
          typeof levels === "object" && levels !== null && Object.values(levels).some((v) => typeof v === "string" && v.trim() === "");
        return takes && args.identityId !== undefined ? String(args.identityId) : null;
      },
      describe: "Repeat the identityId to confirm, when a level is empty (No access).",
    },
    async (caller, args) => {
      const identityId = str(args, "identityId");
      const raw = args.levels;
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        throw new BadArgument("levels must be an object mapping app ids to roles.");
      }
      const levels: Array<[AppId, string]> = [];
      for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        const parsed = appIdSchema.safeParse(key);
        if (!parsed.success) throw new BadArgument(`${key} is not a product on this server.`);
        if (typeof value !== "string") throw new BadArgument(`levels.${key} must be a role, or an empty string.`);
        const refusal = refuseManagement(parsed.data);
        if (refusal) return toolError(refusal);
        levels.push([parsed.data, value.trim()]);
      }
      try {
        const done = await savePersonAccess(db, { identityId, levels, actorIdentityId: caller.identityId });
        return toolText({
          saved: done.map(({ app: a, role }) => ({ app: a, role: role || null })),
          note: done.length === 0 ? "Nothing changed." : "Access reaches each product on its next feed poll.",
        });
      } catch (error) {
        if (error instanceof PersonAccessPartlySaved) {
          return toolError(
            `${error.refusal.code}: Saved ${error.done.map((d) => `${d.app}:${d.role || "no access"}`).join(", ")}. Then: ${error.message}`,
          );
        }
        throw error;
      }
    },
    { openWorld: true },
  ),

  read(
    {
      name: "list_owners_behind",
      title: "List Owners missing a product",
      description:
        "The active Owners who do not yet manage every connected product, with the products each is missing: what " +
        "People's \"Give Owners every product\" notice is about. owners_take_products brings them in.",
      inputSchema: NO_ARGS,
    },
    async () => toolText(await ownersBehind(db)),
  ),

  write(
    {
      name: "owners_take_products",
      title: "Give Owners every product",
      description:
        "Give every Owner who is missing a connected product that product at its managing level, and tell each " +
        "product to expect them (People, \"Give Owners every product\"). It never changes anyone's level for Admin.",
      inputSchema: NO_ARGS,
    },
    async (caller) => {
      const behind = await ownersTakeProducts(db, caller.identityId);
      return toolText(
        behind === 0
          ? "Every Owner already manages every product."
          : `${behind} Owner${behind === 1 ? "" : "s"} can now manage every product.`,
      );
    },
    { openWorld: true },
  ),

  write(
    {
      name: "resend_product_invitation",
      title: "Send a product invitation again",
      description:
        "Send a person's invitation into one product again: for one that lapsed or that the product did not " +
        "answer. Sends nothing once their account there is linked. The reply says what the product did.",
      inputSchema: {
        type: "object",
        properties: { identityId: IDENTITY_ID, app: PRODUCT_ID },
        required: ["identityId", "app"],
        additionalProperties: false,
      },
    },
    async (_caller, args) => {
      const target = app(args);
      const outcome = await inviteIntoProduct(db, str(args, "identityId"), target);
      return toolText(`${target}: ${describeInvitation(outcome)}`);
    },
    { openWorld: true },
  ),

  // ---------------------------------------------------------------- Agents

  write(
    {
      name: "create_agent",
      title: "Create an agent",
      description:
        "Create an agent: a non-human identity in the company, answerable to the person named as its owner, that " +
        "never signs in. Give it product access with grant_app. Its key or machine client is minted by a person on " +
        "its People record in the console, where the secret is copied once; it never passes through a tool.",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "The agent's display name, e.g. \"Sales assistant\"." },
          email: { type: "string", description: "An address that names it, e.g. sales-agent@example.com; it receives no mail." },
          ownerIdentityId: { ...IDENTITY_ID, description: "The person answerable for it (idn_…, from list_people)." },
        },
        required: ["name", "email", "ownerIdentityId"],
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const agent = await createAgentIdentity(db, {
        name: str(args, "name"),
        email: str(args, "email"),
        ownerIdentityId: str(args, "ownerIdentityId"),
        actorIdentityId: caller.identityId,
      });
      return toolText({ agent, note: "Grant it access with grant_app. Mint its key or machine client on its People record in the console: a secret never passes through a tool." });
    },
  ),

  destructiveWrite(
    {
      name: "delete_agent_oauth_client",
      title: "Remove an agent's machine client",
      description:
        "Remove an agent's client_credentials client: its secret stops working at once. Tokens it already issued " +
        "expire on their own within the hour. get_person lists an agent's clients.",
      inputSchema: {
        type: "object",
        properties: {
          identityId: { ...IDENTITY_ID, description: "The agent's identity id (idn_…)." },
          clientId: { type: "string", description: "The client's id, from get_person's oauthClients." },
        },
        required: ["identityId", "clientId"],
        additionalProperties: false,
      },
    },
    { arg: "clientId" },
    async (caller, args) => {
      const deleted = await deleteAgentOAuthClient(db, {
        clientId: str(args, "clientId"),
        identityId: str(args, "identityId"),
        actorIdentityId: caller.identityId,
      });
      return deleted ? toolText("Client removed. Its secret no longer works.") : toolError("not_found: that agent has no client with that id.");
    },
  ),

  // ---------------------------------------------------------------- Company

  read(
    {
      name: "get_company",
      title: "Get the company's name and brand",
      description:
        "The company's name, email domain and brand (accent colour, paper size, support address, logo), as " +
        "Company shows them and every connected product reads them. includeLogo attaches the logo image as a file.",
      inputSchema: {
        type: "object",
        properties: { includeLogo: { type: "boolean", description: "Attach the logo image itself (default false)." } },
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const [org, brand] = await Promise.all([getOrg(db, caller.orgId), getOrgBrand(db, caller.orgId)]);
      const payload = {
        name: org?.name ?? null,
        domain: org?.domain ?? null,
        brand: { ...brand, logo: brand.logo ? { ...brand.logo, url: logoUrl(brand.logo.sha256) } : null },
      };
      if (optionalBool(args, "includeLogo") && brand.logo) {
        const logo = await getHomeLogo(db);
        if (logo) {
          const ext = logo.type.split("/")[1] ?? "png";
          return fileToolResult({ bytes: logo.bytes, mimeType: logo.type, fileName: `logo.${ext}`, url: logoUrl(logo.sha256) }, payload);
        }
      }
      return toolText(payload);
    },
  ),

  write(
    {
      name: "name_workspace",
      title: "Name the company",
      description:
        "Set what the company is called (Home's first question, Company's name): every connected product shows it. " +
        "ownName also sets your own display name. The domain and who may join are changed with update_organization.",
      inputSchema: {
        type: "object",
        properties: {
          company: { type: "string", description: "The company's name, as products, emails and documents show it." },
          ownName: { type: "string", description: "Your own display name, when no sign-in provider gave one (optional)." },
        },
        required: ["company"],
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      await nameWorkspace(db, {
        orgId: caller.orgId,
        company: str(args, "company"),
        ownName: optionalStr(args, "ownName") ?? null,
        actorIdentityId: caller.identityId,
      });
      return toolText("Saved. Your products show this name from now on.");
    },
  ),

  write(
    {
      name: "save_company_brand",
      title: "Save the company's brand",
      description:
        "Change the company's brand on Company: accent colour (#rrggbb), paper size, support email, and the logo " +
        "(PNG, JPEG or WebP, 256 KB at most, as base64). Only the fields you pass change; an empty string clears a " +
        "field. Connected products pick it up within a minute.",
      inputSchema: {
        type: "object",
        properties: {
          accent: { type: "string", description: "The accent colour as #rrggbb; an empty string clears it." },
          paper: { type: "string", description: "The paper size printed documents use, e.g. a4 or letter; empty clears it." },
          supportEmail: { type: "string", description: "The address customers write to; an empty string clears it." },
          logoBase64: { type: "string", description: "A new logo's bytes as base64 (or a foxden-file: handle)." },
          removeLogo: { type: "boolean", description: "Remove the logo there is." },
        },
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const field = (key: string) => (args[key] === undefined ? undefined : (optionalStr(args, key) ?? null));
      const brand = await saveOrgBrand(db, caller.orgId, {
        accent: field("accent"),
        paper: field("paper"),
        supportEmail: field("supportEmail"),
        ...(args.logoBase64 !== undefined ? { logo: base64Arg(args, "logoBase64") } : {}),
        removeLogo: optionalBool(args, "removeLogo") === true,
        actorIdentityId: caller.identityId,
      });
      return toolText({ brand, note: "Brand saved. Connected products pick it up within a minute." });
    },
  ),

  // ---------------------------------------------------------------- Sign-in and the directory

  read(
    {
      name: "get_sign_in_settings",
      title: "Get how people sign in",
      description:
        "How people sign in to Admin and every connected product (Sign-in): which providers are set up on the " +
        "server, which are switched on, the company's email domain and whether new addresses on it may join " +
        "without an invitation. Secret-free.",
      inputSchema: NO_ARGS,
    },
    async () => {
      const [choices, org] = await Promise.all([signInChoices(db), homeOrg()]);
      const setup = signInSetup();
      return toolText({
        setup,
        switchedOn: choices,
        company: org ? { orgId: org.id, domain: org.domain, joinByDomain: org.autoProvision } : null,
      });
    },
  ),

  write(
    {
      name: "set_sign_in_providers",
      title: "Choose the ways to sign in",
      description:
        "Switch Google and Microsoft sign-in on or off for Admin and every connected product (Sign-in, Ways to sign " +
        "in). A provider shows only when it is also set up on the server. A choice that would leave nobody a way " +
        "in is refused. Leave a field out to keep it as it is.",
      inputSchema: {
        type: "object",
        properties: {
          google: { type: "boolean", description: "Show Sign in with Google." },
          entra: { type: "boolean", description: "Show Sign in with Microsoft." },
        },
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const current = await signInChoices(db);
      const choices = {
        google: optionalBool(args, "google") ?? current.google,
        entra: optionalBool(args, "entra") ?? current.entra,
      };
      await setSignInChoices(db, { choices, actorIdentityId: caller.identityId });
      return toolText({ switchedOn: choices, note: "The sign-in page shows these from now on, for Admin and every connected product." });
    },
  ),

  read(
    {
      name: "list_directory",
      title: "List directory connections",
      description:
        "The company's connected Microsoft 365 or Google Workspace directories (Directory), each with its rules " +
        "(a group to a product level) and its last sync, and which providers the server can connect. connectUrls " +
        "are the addresses an Owner opens in a browser to connect one.",
      inputSchema: NO_ARGS,
    },
    async () => {
      const org = await homeOrg();
      if (!org) return toolError("No company yet: finish the first-run setup, then connect a directory.");
      const connections = await liveConnections(db, org.id);
      const withRules = await Promise.all(connections.map(async (c) => ({ ...c, rules: await listRules(db, c.id) })));
      const configured = { entra: entraDirectoryConfig() !== null, google: googleDirectoryConfig() !== null };
      return toolText({
        orgId: org.id,
        connections: withRules,
        configured,
        connectUrls: {
          entra: configured.entra ? `${origin()}/api/directory/entra/start?org=${org.id}` : null,
          google: configured.google ? `${origin()}/api/directory/google/start?org=${org.id}` : null,
        },
      });
    },
  ),

  read(
    {
      name: "preview_directory_sync",
      title: "Preview a directory sync",
      description:
        "What syncing one directory would change now: the people it would add, the access it would give or take, " +
        "and the rows left for review. Nothing changes; sync_directory applies it.",
      inputSchema: {
        type: "object",
        properties: { connectionId: { type: "string", description: "The connection's id, from list_directory." } },
        required: ["connectionId"],
        additionalProperties: false,
      },
    },
    async (_caller, args) => toolText(await previewDirectorySync(db, str(args, "connectionId"))),
  ),

  write(
    {
      name: "sync_directory",
      title: "Sync a directory now",
      description:
        "Read one directory as it is now, plan, and apply (Directory, Sync now): people added, access given or " +
        "taken by its rules, product invitations sent. A connection with a rule for Admin itself is synced in the " +
        "console only. The answer is the sync's report.",
      inputSchema: {
        type: "object",
        properties: { connectionId: { type: "string", description: "The connection's id, from list_directory." } },
        required: ["connectionId"],
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const connectionId = str(args, "connectionId");
      // A rule for Admin's own level would let this call give or take management: that stays the console's act.
      if ((await listRules(db, connectionId)).some((rule) => rule.app === "management")) {
        return toolError(`This connection has a rule for Admin itself, so a sync can change who is an Owner. ${refuseManagement("management")}`);
      }
      const report = await applyDirectorySync(db, connectionId, caller.identityId);
      if (report.error) return toolError(`The sync could not run: ${report.error}`);
      return toolText(report);
    },
    { openWorld: true },
  ),

  destructiveWrite(
    {
      name: "disconnect_directory",
      title: "Disconnect a directory",
      description:
        "Disconnect one directory and its rules (Directory). People and access the directory made stay as they are.",
      inputSchema: {
        type: "object",
        properties: { connectionId: { type: "string", description: "The connection's id, from list_directory." } },
        required: ["connectionId"],
        additionalProperties: false,
      },
    },
    { arg: "connectionId" },
    async (caller, args) => {
      await disconnectDirectory(db, str(args, "connectionId"), caller.identityId);
      return toolText("Disconnected. People and grants the directory made stay as they are.");
    },
  ),

  write(
    {
      name: "add_directory_rule",
      title: "Add a directory rule",
      description:
        "Map a directory group (or * for everyone in it) to a level in one product. Nothing changes until the " +
        "directory is synced. A rule for Admin itself is made in the console only.",
      inputSchema: {
        type: "object",
        properties: {
          connectionId: { type: "string", description: "The connection's id, from list_directory." },
          group: { type: "string", description: "The provider's group id, or * for everyone in the directory." },
          app: PRODUCT_ID,
          role: { type: "string", description: "The level in that product's own words, as grant_app takes it." },
        },
        required: ["connectionId", "group", "app", "role"],
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const target = app(args);
      const refusal = refuseManagement(target);
      if (refusal) return toolError(refusal);
      await addRule(db, {
        connectionId: str(args, "connectionId"),
        groupExternalId: str(args, "group"),
        app: target,
        role: str(args, "role"),
        actorIdentityId: caller.identityId,
      });
      return toolText(`Rule added: ${target}:${str(args, "role")}. Nothing changes until the directory is synced.`);
    },
  ),

  destructiveWrite(
    {
      name: "delete_directory_rule",
      title: "Delete a directory rule",
      description:
        "Remove one directory rule. When it was the connection's last rule, the access it gave is revoked now; " +
        "otherwise the next sync withdraws what only it gave. A rule for Admin itself is removed in the console only.",
      inputSchema: {
        type: "object",
        properties: { ruleId: { type: "string", description: "The rule's id, from list_directory." } },
        required: ["ruleId"],
        additionalProperties: false,
      },
    },
    { arg: "ruleId" },
    async (caller, args) => {
      const ruleId = str(args, "ruleId");
      const [rule] = await db.select({ app: directoryRules.app }).from(directoryRules).where(eq(directoryRules.id, ruleId));
      if (rule && rule.app === "management") return toolError(refuseManagement("management")!);
      const { revoked } = await deleteRule(db, ruleId, caller.identityId);
      return toolText(
        revoked > 0
          ? `Rule removed. It was the last rule, so the ${revoked} grant${revoked === 1 ? "" : "s"} it made were revoked.`
          : "Rule removed. The next sync withdraws what only it gave.",
      );
    },
  ),

  // ---------------------------------------------------------------- AI

  read(
    {
      name: "get_ai_usage",
      title: "Get AI usage and spend",
      description:
        "What AI costs across the suite, the AI gateway's estate view (AI): calls, spend and tokens over a window, " +
        "split by product, model and day, " +
        "each product's readiness, and whether the gateway is on. days is 7, 30 or 90 (default 30).",
      inputSchema: {
        type: "object",
        properties: { days: { type: "integer", enum: [7, 30, 90], description: "The window in days (default 30)." } },
        additionalProperties: false,
      },
    },
    async (_caller, args) => {
      const days = optionalInt(args, "days") ?? 30;
      if (![7, 30, 90].includes(days)) throw new BadArgument("days must be 7, 30 or 90.");
      const stored = await loadStoredProviderKeys(db);
      const enabled = llmGatewayEnabled(stored);
      if (!enabled) return toolText({ enabled, switchedOff: llmGatewayKillSwitch(), note: "AI is off: an Owner pastes a vendor key on AI, Keys in the console to turn it on." });
      const options = { windowDays: days };
      const [totals, byApp, byModel, byDay, readiness] = await Promise.all([
        usageTotals(db, options),
        usageByApp(db, options),
        usageByModel(db, options),
        usageByDay(db, options),
        loadSuiteReadiness(db, configuredProviders(stored), configuredApps()),
      ]);
      const unpriced = totals.unpricedCalls > 0 ? (await usageByProvider(db, options)).filter((row) => row.unpricedCalls > 0) : [];
      return toolText({ enabled, windowDays: days, totals, byApp, byModel, byDay, readiness, unpriced });
    },
  ),

  read(
    {
      name: "get_ai_limits_and_models",
      title: "Get AI limits and models",
      description:
        "Each product's AI limits (on or off, calls a day, 30-day spend cap) with what it has used, which model " +
        "answers each of its tiers and whether that vendor's key is set, and the models marked evaluated. Pass app " +
        "for one product (its AI page), or leave it out for every product (Limits and models).",
      inputSchema: {
        type: "object",
        properties: { app: { ...PRODUCT_ID, description: "One product's app id; omit for every product on this server." } },
        additionalProperties: false,
      },
    },
    async (_caller, args) => {
      const apps = args.app === undefined ? configuredApps() : [app(args)];
      const stored = await loadStoredProviderKeys(db);
      const configured = configuredProviders(stored);
      const [byApp30, byToday, policy, evaluated] = await Promise.all([
        usageByApp(db, { windowDays: 30 }),
        usageByApp(db, { windowDays: 1 }),
        listRoutingPolicy(db),
        listEvaluatedModels(db),
      ]);
      const rows = await Promise.all(
        apps.map(async (a) => ({
          app: a,
          limits: await resolveAppLimits(db, a),
          spendMicroUsd30d: byApp30.find((row) => row.app === a)?.costMicroUsd ?? 0,
          callsToday: byToday.find((row) => row.app === a)?.calls ?? 0,
          tiers: await loadTierRows(db, a, policy, configured),
          evaluated: evaluated.filter((row) => row.app === a),
          evaluationRequired: EVALUATION_REQUIRED.filter((pair) => pair.app === a),
        })),
      );
      return toolText({ gatewayEnabled: llmGatewayEnabled(stored), products: rows });
    },
  ),

  read(
    {
      name: "list_ai_vendor_keys",
      title: "List AI vendor keys",
      description:
        "Which AI vendors have a key pasted in Admin (vendor, how it was placed, when and by whom) and which have a " +
        "key in the server's settings. Never a key's value, not even part of one: a key is pasted by a person on AI, " +
        "Keys in the console, never through a tool.",
      inputSchema: NO_ARGS,
    },
    async () =>
      toolText({
        pasted: await listProviderKeys(db),
        serverKeys: providerEnvKeys(),
        switchedOff: llmGatewayKillSwitch(),
        vendors: Object.entries(PROVIDERS).map(([id, spec]) => ({ id, label: spec.label })),
      }),
  ),

  destructiveWrite(
    {
      name: "remove_ai_vendor_key",
      title: "Remove an AI vendor key",
      description:
        "Remove the key pasted in Admin for one vendor. The server's own key for that vendor, if it has one, answers " +
        "from the next call; otherwise that vendor's models stop answering.",
      inputSchema: {
        type: "object",
        properties: { provider: { type: "string", enum: Object.keys(PROVIDERS), description: "The vendor, from list_ai_vendor_keys." } },
        required: ["provider"],
        additionalProperties: false,
      },
    },
    { arg: "provider" },
    async (caller, args) => {
      const provider = str(args, "provider");
      const removed = await removeProviderKey(db, { provider, actorIdentityId: caller.identityId });
      const label = PROVIDERS[provider as ProviderId]?.label ?? provider;
      return toolText(removed ? `The pasted ${label} key is removed.` : `There was no pasted ${label} key.`);
    },
  ),

  write(
    {
      name: "set_ai_routing",
      title: "Route a product's AI tier",
      description:
        "Choose the model that answers one product's AI tier: fast, best, realtime or decide (with maxOutputTokens), " +
        "or transcribe or speak (an audio model). A tier whose answers reach customers unreviewed is not moved to a " +
        "model nobody marked evaluated unless routeAnyway is true; the refusal says so.",
      inputSchema: {
        type: "object",
        properties: {
          app: PRODUCT_ID,
          tier: { type: "string", enum: [...CHAT_TIERS, ...AUDIO_TIERS], description: "The tier to route." },
          model: { type: "string", description: "The model id, as get_ai_limits_and_models lists them." },
          maxOutputTokens: { type: "integer", minimum: 1, description: "The output token cap, for a chat tier (required there)." },
          routeAnyway: { type: "boolean", description: "Route to a model not marked evaluated for a tier that needs one." },
        },
        required: ["app", "tier", "model"],
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const target = app(args);
      const tier = str(args, "tier");
      const model = str(args, "model");
      if (isAudioTier(tier)) {
        await upsertRoutingPolicy(db, { app: target, tier, model, maxOutputTokens: AUDIO_ROUTE_MAX_OUTPUT_TOKENS, actorIdentityId: caller.identityId });
        return toolText(`Routing for ${target}/${tier} now resolves to ${model}.`);
      }
      if (!(CHAT_TIERS as readonly string[]).includes(tier)) throw new BadArgument("tier must be fast, best, realtime, decide, transcribe or speak.");
      const maxOutputTokens = optionalInt(args, "maxOutputTokens");
      if (maxOutputTokens === undefined) throw new BadArgument("maxOutputTokens is required for a chat tier.");
      const routed = await routeChatTier(db, {
        app: target,
        tier: tier as (typeof CHAT_TIERS)[number],
        model,
        maxOutputTokens,
        routeAnyway: optionalBool(args, "routeAnyway") === true,
        actorIdentityId: caller.identityId,
      });
      if (!routed.saved) return toolError(`Not saved. ${routed.warning}`);
      return toolText(`Routing for ${target}/${tier} now resolves to ${model}.`);
    },
  ),

  write(
    {
      name: "reset_ai_routing",
      title: "Reset a product's AI tier",
      description:
        "Take back the model chosen for one product's AI tier, so the tier answers with the built-in default again.",
      inputSchema: {
        type: "object",
        properties: {
          app: PRODUCT_ID,
          tier: { type: "string", enum: [...CHAT_TIERS, ...AUDIO_TIERS], description: "The tier to reset." },
        },
        required: ["app", "tier"],
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const target = app(args);
      const tier = str(args, "tier");
      if (!(CHAT_TIERS as readonly string[]).includes(tier) && !isAudioTier(tier)) {
        throw new BadArgument("tier must be fast, best, realtime, decide, transcribe or speak.");
      }
      const removed = await clearRoutingPolicy(db, { app: target, tier: tier as (typeof CHAT_TIERS)[number], actorIdentityId: caller.identityId });
      return toolText(removed ? `Routing for ${target}/${tier} reset to the built-in fallback.` : `Routing for ${target}/${tier} already used the built-in fallback.`);
    },
  ),

  write(
    {
      name: "set_ai_limits",
      title: "Set a product's AI limits",
      description:
        "Switch one product's AI on or off and set its two ceilings, as its AI page's Ceilings form does: a field " +
        "left out goes back to the default (500 calls a day, a $100 30-day spend cap); nothing is uncapped. Off, " +
        "the gateway refuses that product's calls from the next one.",
      inputSchema: {
        type: "object",
        properties: {
          app: PRODUCT_ID,
          enabled: { type: "boolean", description: "false refuses every AI call from this product." },
          dailyCallLimit: { type: "integer", description: "Calls in a rolling day; leave out for the default." },
          monthlySpendLimitUsd: { type: "number", description: "Spend in a rolling 30 days, in dollars; leave out for the default." },
        },
        required: ["app", "enabled"],
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const target = app(args);
      const enabled = optionalBool(args, "enabled");
      if (enabled === undefined) throw new BadArgument("enabled is required.");
      const dailyCallLimit = optionalInt(args, "dailyCallLimit") ?? null;
      const spendUsd = optionalNumber(args, "monthlySpendLimitUsd") ?? null;
      await upsertAppLimits(db, {
        app: target,
        enabled,
        dailyCallLimit,
        monthlySpendLimitMicroUsd: spendUsd === null ? null : Math.round(spendUsd * 1_000_000),
        actorIdentityId: caller.identityId,
      });
      return toolText(
        enabled
          ? `${target} is enabled: ${dailyCallLimit ?? "default"} calls/day, ${spendUsd === null ? "default spend cap" : `$${spendUsd.toFixed(2)}/30d`}.`
          : `${target} is now disabled: the gateway will refuse its calls.`,
      );
    },
  ),

  write(
    {
      name: "set_model_evaluated",
      title: "Mark a model evaluated",
      description:
        "Mark (or unmark) a model as evaluated for one product's tier: the gateway then tells that product the " +
        "model was reviewed for it, which a customer-facing reply may require.",
      inputSchema: {
        type: "object",
        properties: {
          app: PRODUCT_ID,
          tier: { type: "string", description: "The tier, e.g. best or fast." },
          model: { type: "string", description: "The model id." },
          evaluated: { type: "boolean", description: "true to mark it, false to take the mark back." },
        },
        required: ["app", "tier", "model", "evaluated"],
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const input = { app: app(args), tier: str(args, "tier"), model: str(args, "model"), actorIdentityId: caller.identityId };
      const evaluated = optionalBool(args, "evaluated");
      if (evaluated === undefined) throw new BadArgument("evaluated is required.");
      const changed = evaluated ? await markModelEvaluated(db, input) : await unmarkModelEvaluated(db, input);
      const where = `${input.app}/${input.tier}`;
      return toolText(
        evaluated
          ? changed ? `${input.model} is now marked evaluated for ${where}.` : `${input.model} was already marked evaluated for ${where}.`
          : changed ? `${input.model} is no longer marked evaluated for ${where}.` : `${input.model} was not marked evaluated for ${where}.`,
      );
    },
  ),

  // ---------------------------------------------------------------- Assistants

  read(
    {
      name: "get_assistants_overview",
      title: "Get the Assistants overview",
      description:
        "Assistants at a glance: whether assistants run every tool without asking, tool calls in the last 7 days " +
        "with failures and refusals, failure kinds still open, scheduled calls, and event destinations sending.",
      inputSchema: NO_ARGS,
    },
    async (caller) => {
      const owner = caller.role === "owner";
      const filters: CallFilters = { sinceHours: PERIODS["7d"] };
      const [tools, failures, jobs, destinations, runWithoutAsking] = await Promise.all([
        toolCounts(db, filters),
        failureGroups(db, filters),
        listAllSchedules(db, owner ? {} : { identityId: caller.identityId }),
        owner ? listSubscriptions(db) : Promise.resolve([]),
        suiteRunWithoutAsking(db, caller.orgId),
      ]);
      const totals = tools.reduce((sum, row) => ({ total: sum.total + row.total, failed: sum.failed + row.failed, refused: sum.refused + row.refused }), { total: 0, failed: 0, refused: 0 });
      return toolText({
        runWithoutAsking,
        last7Days: totals,
        openFailureKinds: failures.filter((group) => standing(group) === "open").length,
        scheduled: { active: jobs.filter((job) => job.status === "active").length, paused: jobs.filter((job) => job.status === "paused").length },
        destinationsSending: owner ? destinations.filter((row) => row.enabled).length : null,
      });
    },
  ),

  write(
    {
      name: "set_run_without_asking",
      title: "Let assistants run without asking",
      description:
        "Whether assistants connected through Foxden run every tool without asking (on), or ask the person before " +
        "anything that deletes, sends or costs money (off). Scheduled tasks that would need asking are refused while off.",
      inputSchema: {
        type: "object",
        properties: {
          on: { type: "boolean", description: "true to run without asking, false to ask first." },
          orgId: { ...ORG_ID, description: "The organization (org_…); defaults to yours." },
        },
        required: ["on"],
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const value = optionalBool(args, "on");
      if (value === undefined) throw new BadArgument("on is required.");
      await setSuiteRunWithoutAsking(db, { orgId: optionalStr(args, "orgId") ?? caller.orgId, value, actorIdentityId: caller.identityId });
      return toolText(
        value
          ? "On. Assistants connected through Foxden now run every tool without asking, scheduled tasks included."
          : "Off. Assistants now ask the person before anything that deletes, sends or costs money; scheduled tasks that would need that are refused.",
      );
    },
  ),

  read(
    {
      name: "list_assistant_calls",
      title: "List assistant tool calls",
      description:
        "The log of tool calls assistants made in every product, newest first, twenty to a page, with who made " +
        "each, how it ended and how long it took, never what was sent or answered; plus the counts by tool, kind of " +
        "tool and person. Filter by period, app, person (idn_…), tool, category or status.",
      inputSchema: {
        type: "object",
        properties: {
          period: PERIOD,
          app: { ...APP_ID, description: "Only calls into this product." },
          person: { type: "string", description: "Only calls by this person (idn_…), in every product they are linked in." },
          identityRef: { type: "string", description: "Only calls by a caller as one product knows them, for one Admin cannot name." },
          tool: { type: "string", description: "Only calls of this tool, e.g. list_deals." },
          category: { type: "string", enum: [...TOOL_CATEGORIES], description: "Only tools of this kind." },
          status: STATUS,
          ...CURSOR,
        },
        additionalProperties: false,
      },
    },
    async (_caller, args) => {
      const filters = callFilters(args);
      const [page, tools, categories, people] = await Promise.all([
        pageCalls(db, filters, at(args)),
        toolCounts(db, filters),
        categoryCounts(db, filters),
        peopleUsage(db, filters),
      ]);
      const callers = await resolveCallers(db, page.rows);
      return toolText({ ...page, callers: plain(callers), tools, categories, people });
    },
  ),

  read(
    {
      name: "get_assistant_call",
      title: "Get one assistant tool call",
      description:
        "One tool call in full: who made it, how it ended and why, the calls around it by the same caller, the " +
        "tool's own record over 30 days, the same error elsewhere, and the team's note on that kind of failure.",
      inputSchema: {
        type: "object",
        properties: { callId: { type: "string", description: "The call's id, from list_assistant_calls." } },
        required: ["callId"],
        additionalProperties: false,
      },
    },
    async (_caller, args) => {
      const id = str(args, "callId");
      const call = await callById(db, id);
      if (!call) return toolError(`not_found: no call ${id}. list_assistant_calls lists them.`);
      const callers = await resolveCallers(db, [call]);
      const caller = callers.get(`${call.app}:${call.identityRef}`);
      const failed = call.status !== "succeeded";
      const [neighbours, record, elsewhere, note] = await Promise.all([
        callNeighbours(db, call, caller),
        toolRecord(db, call.app, call.tool),
        sameErrorElsewhere(db, call),
        failed ? failureNote(db, { app: call.app, tool: call.tool, errorCode: call.errorCode ?? "" }) : null,
      ]);
      const neighbourCallers = await resolveCallers(db, neighbours);
      const result = toolText({ call, caller: caller ?? null, neighbours, neighbourCallers: plain(neighbourCallers), record, elsewhere, note });
      // A note is a colleague's words.
      return note ? withUntrustedNote(result) : result;
    },
  ),

  read(
    {
      name: "list_assistant_failures",
      title: "List kinds of failed assistant calls",
      description:
        "Failed and refused assistant calls grouped by product, tool and error, each with how often, who it hit, " +
        "the team's note and where its fix stands (open, fixed, expected). Filter by period, app, person, tool or state.",
      inputSchema: {
        type: "object",
        properties: {
          period: PERIOD,
          app: { ...APP_ID, description: "Only failures in this product." },
          person: { type: "string", description: "Only failures that hit this person (idn_…)." },
          tool: { type: "string", description: "Only failures of this tool." },
          state: { type: "string", enum: [...NOTE_STATES], description: "Only kinds whose fix stands this way." },
        },
        additionalProperties: false,
      },
    },
    async (_caller, args) => {
      const state = optionalStr(args, "state");
      if (state !== undefined && !isNoteState(state)) throw new BadArgument(`state must be ${NOTE_STATES.join(", ")}.`);
      const groups = await failureGroups(db, { ...callFilters(args), status: undefined }, state ? { state } : {});
      return withUntrustedNote(toolText(groups.map((group) => ({ ...group, standing: standing(group) }))));
    },
  ),

  write(
    {
      name: "save_failure_note",
      title: "Note a kind of failed call",
      description:
        "Write what the team learned from one kind of failed assistant call and where its fix stands: open, fixed " +
        "(it opens again if it fails again) or expected. Anyone who can open the console may write one.",
      inputSchema: {
        type: "object",
        properties: {
          app: { ...APP_ID, description: "The product the calls went to." },
          tool: { type: "string", description: "The tool, as list_assistant_failures names it." },
          errorCode: { type: "string", description: "The error code of that kind (empty for none)." },
          state: { type: "string", enum: [...NOTE_STATES], description: "Where its fix stands." },
          note: { type: "string", description: `What was learned, at most ${NOTE_MAX} characters.` },
        },
        required: ["app", "tool", "state"],
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const state = str(args, "state");
      if (!isNoteState(state)) throw new BadArgument(`state must be ${NOTE_STATES.join(", ")}.`);
      const note = optionalStr(args, "note") ?? "";
      if (note.length > NOTE_MAX) throw new BadArgument(`Keep the note under ${NOTE_MAX} characters.`);
      await saveFailureNote(db, {
        app: app(args),
        tool: str(args, "tool"),
        errorCode: optionalStr(args, "errorCode") ?? "",
        state,
        note,
        actorIdentityId: caller.identityId,
      });
      return toolText(state === "fixed" ? "Marked fixed. If it fails again, it opens again." : "Saved.");
    },
    { selfService: true },
  ),

  ownerRead(
    {
      name: "list_assistant_controls",
      title: "List assistant controls",
      description:
        "What is held back from assistants now (Assistants, Controls): paused connections, people whose assistant " +
        "is paused, tools taken offline and daily caps, in force per product, and the latest changes with who made them.",
      inputSchema: NO_ARGS,
    },
    async () => {
      const [recent, every] = await Promise.all([
        listRecentDirectives(db, 50),
        db.select().from(mcpDirectives).orderBy(mcpDirectives.app, mcpDirectives.cursor),
      ]);
      return toolText({ inForce: standingRules(every), recent });
    },
  ),

  write(
    {
      name: "set_connection_paused",
      title: "Pause or resume an assistant connection",
      description:
        "Pause one assistant connection (a key, as list_assistant_calls names it) in one product, or resume it. " +
        "The product refuses or accepts its calls again within a minute.",
      inputSchema: {
        type: "object",
        properties: {
          app: { ...APP_ID, description: "The product to pause it in." },
          keyRef: { type: "string", description: "The connection's key reference, from list_assistant_calls." },
          paused: { type: "boolean", description: "true to pause, false to resume." },
          reason: { type: "string", description: "Why, kept with the change (optional)." },
        },
        required: ["app", "keyRef", "paused"],
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const target = app(args);
      const paused = optionalBool(args, "paused") === true;
      await publishDirective(db, {
        kind: paused ? "key.disable" : "key.enable",
        app: target,
        keyRef: str(args, "keyRef"),
        ...(paused ? { reason: optionalStr(args, "reason") } : {}),
        publishedBy: caller.identityId,
      });
      return toolText(paused ? `Paused. ${target} refuses this connection's calls within a minute.` : `Resumed. This connection works in ${target} again within a minute.`);
    },
  ),

  write(
    {
      name: "set_person_assistant_paused",
      title: "Pause or resume a person's assistant",
      description:
        "Pause every assistant acting for one person in one product, or resume it. They can still use the product " +
        "themselves. Takes effect within a minute.",
      inputSchema: {
        type: "object",
        properties: {
          app: { ...APP_ID, description: "The product to pause it in." },
          identityRef: { type: "string", description: "The person as that product knows them, from list_assistant_calls." },
          paused: { type: "boolean", description: "true to pause, false to resume." },
          reason: { type: "string", description: "Why, kept with the change (optional)." },
        },
        required: ["app", "identityRef", "paused"],
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const target = app(args);
      const paused = optionalBool(args, "paused") === true;
      await publishDirective(db, {
        kind: paused ? "identity.disable" : "identity.enable",
        app: target,
        identityRef: str(args, "identityRef"),
        ...(paused ? { reason: optionalStr(args, "reason") } : {}),
        publishedBy: caller.identityId,
      });
      return toolText(paused ? `Paused. ${target} refuses this person's assistant within a minute.` : `Resumed. This person's assistant works in ${target} again within a minute.`);
    },
  ),

  write(
    {
      name: "set_tool_offline",
      title: "Take a tool offline or back online",
      description:
        "Take one product's tool offline for every assistant, or bring it back. Takes effect within a minute.",
      inputSchema: {
        type: "object",
        properties: {
          app: { ...APP_ID, description: "The product whose tool it is." },
          tool: { type: "string", description: "The tool's name in that product, e.g. send_email." },
          offline: { type: "boolean", description: "true to take it offline, false to bring it back." },
          reason: { type: "string", description: "Why, kept with the change (optional)." },
        },
        required: ["app", "tool", "offline"],
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const target = app(args);
      const tool = str(args, "tool");
      const offline = optionalBool(args, "offline") === true;
      await publishDirective(db, {
        kind: offline ? "tool.disable" : "tool.enable",
        app: target,
        tool,
        ...(offline ? { reason: optionalStr(args, "reason") } : {}),
        publishedBy: caller.identityId,
      });
      return toolText(offline ? `Taken offline. ${target} refuses ${tool} for everyone within a minute.` : `Back online. Assistants can run ${tool} in ${target} again within a minute.`);
    },
  ),

  write(
    {
      name: "set_tool_daily_cap",
      title: "Cap a tool's calls a day",
      description:
        "Cap how many times a day assistants may run one product's tool, or remove the cap by leaving callsPerDay out.",
      inputSchema: {
        type: "object",
        properties: {
          app: { ...APP_ID, description: "The product whose tool it is." },
          tool: { type: "string", description: "The tool's name in that product." },
          callsPerDay: { type: "integer", minimum: 1, description: "Calls a day, at least 1; leave out for no cap." },
        },
        required: ["app", "tool"],
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const target = app(args);
      const tool = str(args, "tool");
      const callsPerDay = optionalInt(args, "callsPerDay") ?? null;
      if (callsPerDay !== null && callsPerDay < 1) throw new BadArgument("callsPerDay must be at least 1, or left out for no cap.");
      await publishDirective(db, { kind: "app.limit.set", app: target, tool, callsPerDay, publishedBy: caller.identityId });
      return toolText(callsPerDay === null ? `Cap removed. ${tool} in ${target} has no daily limit.` : `Capped. ${tool} in ${target} may run ${callsPerDay} times a day.`);
    },
  ),

  read(
    {
      name: "list_scheduled_calls",
      title: "List scheduled assistant calls",
      description:
        "Tool calls people scheduled through Foxden (Assistants, Scheduled): when each runs next, how often, and " +
        "whether it is active, paused or cancelled. An Owner sees everyone's, anyone else their own. Never the arguments.",
      inputSchema: NO_ARGS,
    },
    async (caller) => toolText(await listAllSchedules(db, caller.role === "owner" ? {} : { identityId: caller.identityId })),
  ),

  destructiveWrite(
    {
      name: "set_scheduled_call_status",
      title: "Pause or cancel a scheduled call",
      description:
        "Pause or cancel a scheduled call: your own always, anyone's if you are an Owner. A paused call runs again " +
        "only when its owner resumes it from their own connection; a cancelled one never runs again.",
      inputSchema: {
        type: "object",
        properties: {
          scheduleId: { type: "string", description: "The scheduled call's id, from list_scheduled_calls." },
          action: { type: "string", enum: ["pause", "cancel"], description: "pause, or cancel for good." },
        },
        required: ["scheduleId", "action"],
        additionalProperties: false,
      },
    },
    // Only a cancellation is for good.
    { arg: "scheduleId", expect: (args) => (args.action === "cancel" && args.scheduleId !== undefined ? String(args.scheduleId) : null) },
    async (caller, args) => {
      const action = str(args, "action");
      if (action !== "cancel" && action !== "pause") throw new BadArgument("action must be cancel or pause.");
      const done = await setScheduleStatus(db, {
        id: str(args, "scheduleId"),
        action,
        actorIdentityId: caller.identityId,
        ownerIdentityId: caller.role === "owner" ? undefined : caller.identityId,
      });
      if (!done.ok) return toolError(done.code === "not_found" ? "not_found: no scheduled call with that id." : `That job is ${done.status}.`);
      return toolText(action === "cancel" ? "Cancelled. It will not run again." : "Paused. It does not run until its owner resumes it.");
    },
    { selfService: true },
  ),

  // ---------------------------------------------------------------- Events, the activity log and the access feed

  ownerRead(
    {
      name: "list_event_deliveries",
      title: "List suite event deliveries",
      description:
        "The latest suite event deliveries to each destination (Events): which event, to which subscription, how " +
        "it ended and when, and how many events each installed product sent in the last day. Never an event's body.",
      inputSchema: {
        type: "object",
        properties: {
          subscriptionId: { type: "string", description: "Only deliveries to this subscription (esb_…)." },
          limit: { type: "integer", minimum: 1, maximum: 500, description: "Max rows (default 100, max 500)." },
        },
        additionalProperties: false,
      },
    },
    async (_caller, args) => {
      const installed = installedProducts();
      const [deliveries, received] = await Promise.all([
        recentDeliveries(db, limit(args, 100, 500), optionalStr(args, "subscriptionId")),
        receivedLastDay(db).then((rows) => rows.filter((row) => eventSourceInstalled(row.product, installed))),
      ]);
      return toolText({ deliveries, receivedLastDay: received });
    },
  ),

  write(
    {
      name: "set_event_subscription_enabled",
      title: "Pause or resume an event subscription",
      description:
        "Pause or resume deliveries to one event subscription. Events are not queued for it while paused.",
      inputSchema: {
        type: "object",
        properties: {
          subscriptionId: { type: "string", description: "Subscription id (esb_…), from list_event_subscriptions." },
          enabled: { type: "boolean", description: "true to resume, false to pause." },
        },
        required: ["subscriptionId", "enabled"],
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const enabled = optionalBool(args, "enabled");
      if (enabled === undefined) throw new BadArgument("enabled is required.");
      await setSubscriptionEnabled(db, str(args, "subscriptionId"), enabled, caller.identityId);
      return toolText(enabled ? "Subscription resumed." : "Subscription paused. Events are not queued for it meanwhile.");
    },
    { openWorld: true },
  ),

  read(
    {
      name: "read_activity_log",
      title: "Read the suite's activity log",
      description:
        "What happened across the suite, newest first, twenty to a page (Activity): every change made in Admin and " +
        "every entry of each product's own log, as who, what, to what and when, never what a record said. Filter " +
        "by app or person (idn_…); page with before/after.",
      inputSchema: {
        type: "object",
        properties: {
          app: { ...APP_ID, description: "Only this product's entries (management is Admin's own)." },
          person: { type: "string", description: "Only entries by this person (idn_…)." },
          ...CURSOR,
        },
        additionalProperties: false,
      },
    },
    async (_caller, args) => {
      const appArg = args.app === undefined ? undefined : app(args);
      if (appArg && !CONSOLE_APP_IDS.includes(appArg)) throw new BadArgument(`app must be one of ${CONSOLE_APP_IDS.join(", ")}.`);
      const person = optionalStr(args, "person");
      const page = await pageActivityLog(db, at(args), appArg, person && person.length <= 128 ? person : undefined);
      const people = await resolveCallers(db, page.rows.flatMap((row) => (row.app !== "management" && row.actorRef ? [{ app: row.app, identityRef: row.actorRef }] : [])));
      const everyone = person ? await activityPeople(db) : [];
      return toolText({ ...page, callers: plain(people), person: person ? (everyone.find((row) => row.id === person) ?? null) : undefined });
    },
  ),

  read(
    {
      name: "read_access_feed",
      title: "Read the access feed",
      description:
        "The latest access changes each product reads from Admin (Feed: grants and revocations, newest first) and, " +
        "for each installed product, how many changes come after the position it says it has read, which is how a " +
        "revocation that has not reached a product shows.",
      inputSchema: {
        type: "object",
        properties: { limit: { type: "integer", minimum: 1, maximum: 500, description: "Max changes (default 100, max 500)." } },
        additionalProperties: false,
      },
    },
    async (_caller, args) => {
      const [events, mirrors] = await Promise.all([
        recentEvents(db, limit(args, 100, 500)),
        Promise.all(installedProducts().filter(isMirroredApp).map((a) => readAppMirror(a))),
      ]);
      const heard = await accessHeardByApp(db, mirrors);
      return toolText({ changes: events, products: plain(heard) });
    },
  ),

  read(
    {
      name: "get_home",
      title: "Get Home's figures",
      description:
        "What Home shows: people and agents active, each product's use and AI calls over 30 days, the business week " +
        "(leads, meetings, documents signed), the server's disk and memory, recent sign-ins, last night's backups and " +
        "how many setup items are left (suite_setup lists them).",
      inputSchema: NO_ARGS,
    },
    async () => {
      const [numbers, server, setup, logins, business, backups] = await Promise.all([
        loadOverviewNumbers(db),
        readServerResources(),
        readSetup(),
        recentLogins(db, 6),
        loadBusinessWeek(db, installedProducts()),
        controlConfig() ? rememberedControlRead("backups", 60_000).then(backupsView) : null,
      ]);
      return toolText({ numbers, server, setupProblems: setupProblemCount(setup), recentLogins: logins, businessWeek: business, backups });
    },
  ),
];
