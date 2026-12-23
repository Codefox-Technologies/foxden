import { eq } from "drizzle-orm";
import { appIdSchema, type AppId } from "@codefox/shared/contracts/events.ts";
import { fileToolResult } from "@codefox/shared/mcp/file-result.ts";
import { configuredProviders, entraDirectoryConfig, env, googleDirectoryConfig, llmGatewayEnabled, llmGatewayKillSwitch, providerEnvKeys } from "@/config/env";
import { db } from "@/db/client";
import { directoryRules } from "@/db/schema";
import { configuredApps } from "@/lib/configured-apps";
import { consoleAppIds } from "@/lib/console-apps";
import { pageAt } from "@/lib/keyset";
import { companyMonth } from "@/lib/month";
import { loadOverviewNumbers } from "@/lib/overview";
import { products } from "./server-tools";
import { readServerResources } from "@/lib/server-resources";
import { TOOL_CATEGORIES, type ToolCategory } from "@/lib/tool-categories";
import { loadTierRows } from "@/app/(console)/usage/app-routing";
import { getOrgBrand, getHomeLogo, logoUrl, saveOrgBrand } from "@/modules/brand/service";
import {
  addRule,
  applyDirectorySync,
  checkDirectory,
  deleteRule,
  disconnectDirectory,
  listRules,
  liveConnections,
} from "@/modules/directory/service";
import { openAsks } from "@/modules/access-asks/service";
import { checkAccess } from "@/modules/grants/access-check";
import { ownersTakeProducts, PersonAccessPartlySaved, savePersonAccess } from "@/modules/grants/person-access";
import { GrantRefused, grantsForIdentity } from "@/modules/grants/service";
import { createAgentIdentity, getIdentity, listIdentities } from "@/modules/identities/service";
import { AUDIO_ROUTE_MAX_OUTPUT_TOKENS, isAudioTier } from "@/modules/llm/audio-routing";
import { EVALUATION_REQUIRED, listEvaluatedModels, markModelEvaluated, unmarkModelEvaluated } from "@/modules/llm/evaluated";
import { listProviderKeys, loadStoredProviderKeys, removeProviderKey } from "@/modules/llm/keys";
import { resolveAppLimits, resolveDeploymentLimits, setAppImagesEnabled, upsertAppLimits, upsertDeploymentLimits } from "@/modules/llm/limits";
import { clearRoutingPolicy, listRoutingPolicy, upsertRoutingPolicy } from "@/modules/llm/policy";
import { usageByApp, usageByDay, usageByModel, usageByProvider, usageTotals } from "@/modules/llm/queries";
import { loadSuiteReadiness, offersImages } from "@/modules/llm/readiness";
import { routeChatTier } from "@/modules/llm/route-tier";
import { PROVIDERS, type ProviderId } from "@/modules/llm/providers";
import { DAILY_CAP_MAX, setHold, standingRules, validDailyCap } from "@/modules/mcp-events/holds";
import { PERIODS, pageCalls, peopleUsage, toolCounts, type CallFilters, type Period } from "@/modules/mcp-events/insights";
import { listDirectives, resolveCallers } from "@/modules/mcp-events/service";
import { deleteAgentOAuthClient } from "@/modules/mcp-oauth/service";
import { readProductRoles } from "@/modules/mirror/product-roles";
import { nameWorkspace } from "@/modules/orgs/name-workspace";
import { getOrg, listOrgs, setSuiteRunWithoutAsking, suiteRunWithoutAsking, updateOrg } from "@/modules/orgs/service";
import { activityPeople, pageActivityLog } from "@/modules/product-activity/service";
import { describeInvitation, inviteIntoProduct } from "@/modules/provision/service";
import { backupsView } from "@/modules/server-control/readers";
import { controlConfig, rememberedControlRead } from "@/modules/server-control/client";
import { readSetup, setupProblemCount } from "@/modules/setup/service";
import { setSignInChoices, signInChoices, signInSetup } from "@/modules/signin/doors";
import { setSubscriptionEnabled } from "@/modules/suite-events/service";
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
  identityOf,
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
 * Thin adapters over the `src/modules/**` functions the console calls, with the same actor (see `tools.ts`).
 * Two more rules:
 * - **No tool accepts or returns a credential**: arguments and answers live in the agent's transcript. Pasting
 * a vendor key or minting an agent's key stays a person's act in the console; the tools only read metadata and
 * revoke.
 * - **Nothing here reaches a management grant**: a level for Admin is refused with the elevation guard's
 * words.
 */

async function homeOrg() {
  const orgs = await listOrgs(db);
  return orgs.find((o) => o.id === env().HOME_ORG_ID) ?? orgs.find((o) => o.kind === "home") ?? null;
}

const origin = () => env().APP_ORIGIN.replace(/\/+$/, "");

/** `before` for older rows, `after` for newer. */
const CURSOR = {
  before: { type: "string", description: "A page cursor from the last answer's older field: the page of older rows." },
  after: { type: "string", description: "A page cursor from the last answer's newer field: the page of newer rows." },
} as const;
const at = (args: Record<string, unknown>) => pageAt({ before: optionalStr(args, "before"), after: optionalStr(args, "after") });

const plain = <V>(map: Map<string, V>) => Object.fromEntries(map);

const CHAT_TIERS = ["fast", "best", "realtime"] as const;
const AUDIO_TIERS = ["transcribe", "speak"] as const;
const PERIOD = {
  type: "string",
  enum: Object.keys(PERIODS),
  description: "How far back: 24h, 7d or 30d (default 7d), as Assistants offers.",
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

const PRODUCT_ID = { ...APP_ID, description: "The product's app id (recall is Arctic, communications is Culpeo)." } as const;

export const consoleTools: McpToolset = [
  // ---------------------------------------------------------------- People and product access

  read(
    {
      name: "read_product_roles",
      title: "Read each product's own role for a person",
      description:
        "What each product's own record says a person's role is there, beside the level this console holds for " +
        "them (a person's record). null for a product means unknown: unreachable, or no linked account yet. " +
        "scopes names the products that follow this console's role, with what that means.",
      inputSchema: {
        type: "object",
        properties: { identityId: IDENTITY_ID },
        required: ["identityId"],
        additionalProperties: false,
      },
    },
    async (_caller, args) => toolText(await readProductRoles(db, await identityOf(str(args, "identityId")))),
  ),

  read(
    {
      name: "check_access",
      title: "Check who can open a product",
      description:
        "Whether a person gets into each product, and if not, why and what fixes it: read from their account, what " +
        "they were given and the product's own record. Give identityId for one person, app for one product, or both. " +
        "With app alone it answers for everybody active. canOpen is yes, on_first_sign_in, no, or unknown when the " +
        "product did not say. Use it after giving access, and when somebody reads \"No access\".",
      inputSchema: {
        type: "object",
        properties: { identityId: IDENTITY_ID, app: PRODUCT_ID },
        additionalProperties: false,
      },
    },
    async (_caller, args) => {
      const one = optionalStr(args, "identityId");
      const target = args.app === undefined ? undefined : app(args);
      if (!one && !target) throw new BadArgument("Give identityId, app, or both.");
      const installed = configuredApps();
      const id = one && (await identityOf(one));
      const person = id ? await getIdentity(db, id) : null;
      if (id && !person) return toolError(`No identity ${id}.`);
      const everyone = person
        ? [{ ...person, apps: await grantsForIdentity(db, person.id) }]
        : (await listIdentities(db)).filter((p) => p.status === "active" && p.kind === "person");
      const checked = await checkAccess(db, everyone, target ? [target] : installed, installed);
      return toolText({
        people: checked.map((row, i) => ({ identityId: row.identityId, name: everyone[i]!.name, email: everyone[i]!.email, products: row.products })),
      });
    },
  ),

  ownerRead(
    {
      name: "list_access_requests",
      title: "List requests for a product",
      description:
        "Who asked for a product they do not have, and when, oldest first. Giving it with grant_app or " +
        "save_person_access answers the request and tells them.",
      inputSchema: NO_ARGS,
    },
    async () => toolText(await openAsks(db)),
  ),

  destructiveWrite(
    {
      name: "save_person_access",
      title: "Save a person's product access",
      description:
        "Save a person's level in several products at once, the People record's one Save: levels maps each app id " +
        "to a role in that product's own words, or to an empty string for No access. Only what differs from what " +
        "they hold changes, each through grant_app's and revoke_app's own rules, and each product is told to expect " +
        "them. A refusal stops that person's save and says what was saved before it. Admin's own level is not " +
        "changed here. identityIds gives more people the same levels in the same call (the People table's Change " +
        "access): each is saved apart, and people in the reply says what happened for each.",
      inputSchema: {
        type: "object",
        properties: {
          identityId: IDENTITY_ID,
          identityIds: {
            type: "array",
            description: "More people (idn_…, or email addresses) who get the same levels, up to 100 in all.",
            items: { type: "string" },
          },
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
      const identityId = await identityOf(str(args, "identityId"));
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
      const more = Array.isArray(args.identityIds) ? args.identityIds : [];
      if (more.some((entry) => typeof entry !== "string" || entry === "")) throw new BadArgument("identityIds must be a list of identity ids.");
      const partly = (error: PersonAccessPartlySaved) =>
        `${error.refusal.code}: Saved ${error.done.map((d) => `${d.app}:${d.role || "no access"}`).join(", ")}. Then: ${error.message}`;
      const said = (done: ReadonlyArray<{ app: AppId; role: string }>) => done.map(({ app: a, role }) => ({ app: a, role: role || null }));
      if (more.length === 0) {
        try {
          const done = await savePersonAccess(db, { identityId, levels, actorIdentityId: caller.identityId });
          return toolText({
            saved: said(done),
            note: done.length === 0 ? "Nothing changed." : "Access reaches each product on its next feed poll.",
          });
        } catch (error) {
          if (error instanceof PersonAccessPartlySaved) return toolError(partly(error));
          throw error;
        }
      }
      // Each saved apart, so one person's refusal is said beside them and stops nobody else.
      const ids = [...new Set([identityId, ...(await Promise.all((more as string[]).map(identityOf)))])];
      if (ids.length > 100) throw new BadArgument("Change up to 100 people in one call.");
      const people: Array<{ identityId: string; saved: Array<{ app: AppId; role: string | null }>; refused?: string }> = [];
      for (const id of ids) {
        try {
          people.push({ identityId: id, saved: said(await savePersonAccess(db, { identityId: id, levels, actorIdentityId: caller.identityId })) });
        } catch (error) {
          if (error instanceof PersonAccessPartlySaved) people.push({ identityId: id, saved: said(error.done), refused: partly(error) });
          else if (error instanceof GrantRefused) people.push({ identityId: id, saved: [], refused: `${error.code}: ${error.message}` });
          else throw error;
        }
      }
      return toolText({ people, note: "Access reaches each product on its next feed poll. A person with refused was not changed, or only partly." });
    },
    { openWorld: true },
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
      const outcome = await inviteIntoProduct(db, await identityOf(str(args, "identityId")), target);
      return toolText(`${target}: ${describeInvitation(outcome)}`);
    },
    { openWorld: true },
  ),

  // ---------------------------------------------------------------- Bring people in

  read(
    {
      name: "list_directory",
      title: "List directory connections",
      description:
        "The company's connected Microsoft 365 or Google Workspace directories (People, Bring people in), each with its rules " +
        "(a group to a product level) and the last plan shown or applied, and which providers the server can connect. connectUrls " +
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

  write(
    {
      name: "sync_directory",
      title: "Check a directory, or apply what it would change",
      description:
        "Without plan: read one directory now and answer what syncing would change (people added or suspended, access " +
        "given or taken, what is left to look at) with that plan's id; nobody's access changes. With plan, the id of a " +
        "plan a person has seen: apply it. If the directory says something else by then nothing is applied (applied " +
        "is false) and the new plan is the answer. A connection with a rule for Admin itself is applied in the console only.",
      inputSchema: {
        type: "object",
        properties: {
          connectionId: { type: "string", description: "The connection's id, from list_directory." },
          plan: { type: "string", description: "The plan to apply, as the check answered it. Leave out to check." },
        },
        required: ["connectionId"],
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const connectionId = str(args, "connectionId");
      const shown = optionalStr(args, "plan");
      // A rule for Admin's own level would let this call give or take management: that stays the console's act.
      if (shown && (await listRules(db, connectionId)).some((rule) => rule.app === "management")) {
        return toolError(`This connection has a rule for Admin itself, so a sync can change who is an Owner. ${refuseManagement("management")}`);
      }
      const report = shown
        ? await applyDirectorySync(db, connectionId, shown, caller.identityId)
        : await checkDirectory(db, connectionId);
      if (report.error) return toolError(`The directory could not be read, so nothing was applied: ${report.error}`);
      return toolText(report);
    },
    { openWorld: true },
  ),

  destructiveWrite(
    {
      name: "disconnect_directory",
      title: "Disconnect a directory",
      description:
        "Disconnect one directory and its rules (People, Bring people in). People and access the directory made stay as they are.",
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
        "Map a directory group (or * for everyone in it) to a level in one product. Nothing changes until a " +
        "plan is applied with sync_directory. A rule for Admin itself is made in the console only.",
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
      return toolText(`Rule added: ${target}:${str(args, "role")}. Nothing changes until a plan is applied with sync_directory.`);
    },
  ),

  destructiveWrite(
    {
      name: "delete_directory_rule",
      title: "Delete a directory rule",
      description:
        "Remove one directory rule. When it was the connection's last rule, the access it gave is revoked now; " +
        "otherwise the next applied plan withdraws it. A rule for Admin itself is removed in the console only.",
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
          : "Rule removed. The next applied plan withdraws what only it gave.",
      );
    },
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
        "The company's name, email domain and brand (accent colour, paper size, support address, postal address, country, time zone, logo), as " +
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
        "ownName also sets your own display name. The domain and who may join are changed with set_sign_in_settings.",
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
        "Change the company's brand on Company: accent colour (#rrggbb), paper size, support email, postal address, country, time zone, and the logo " +
        "(PNG, JPEG or WebP, 256 KB at most, as base64). Only the fields you pass change; an empty string clears a " +
        "field. Connected products pick it up within a minute.",
      inputSchema: {
        type: "object",
        properties: {
          accent: { type: "string", description: "The accent colour as #rrggbb; an empty string clears it." },
          paper: { type: "string", description: "The paper size printed documents use, e.g. a4 or letter; empty clears it." },
          supportEmail: { type: "string", description: "The address customers write to; an empty string clears it." },
          postalAddress: { type: "string", description: "Where the company receives post, up to 6 lines with a line break between them; marketing emails print it in their footer. An empty string clears it." },
          country: { type: "string", description: "Where the company works, as a two-letter code like GB. Products read a phone number typed without its country code as one of that country's, where nobody has chosen in the product; an empty string clears it." },
          timeZone: { type: "string", description: "The company's time zone, like Europe/London: a product's own clock until somebody chooses one there. An empty string clears it." },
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
        postalAddress: field("postalAddress"),
        country: field("country"),
        timeZone: field("timeZone"),
        ...(args.logoBase64 !== undefined ? { logo: base64Arg(args, "logoBase64") } : {}),
        removeLogo: optionalBool(args, "removeLogo") === true,
        actorIdentityId: caller.identityId,
      });
      return toolText({ brand, note: "Brand saved. Connected products pick it up within a minute." });
    },
  ),

  // ---------------------------------------------------------------- Sign-in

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
      name: "set_sign_in_settings",
      title: "Change how people sign in",
      description:
        "Change how people sign in (Sign-in): Google and Microsoft on or off for Admin and every connected product, " +
        "the company's email domain, and whether a new address on it may join without an invitation. A provider shows " +
        "only when it is also set up on the server, and a choice that would leave nobody a way in is refused. Only " +
        "the fields you pass change.",
      inputSchema: {
        type: "object",
        properties: {
          google: { type: "boolean", description: "Show Sign in with Google." },
          entra: { type: "boolean", description: "Show Sign in with Microsoft." },
          domain: { type: "string", description: "The company's email domain, e.g. example.com; an empty string removes it." },
          joinByDomain: { type: "boolean", description: "Whether a new address on the domain may join without an invitation." },
        },
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const [google, entra, joinByDomain] = (["google", "entra", "joinByDomain"] as const).map((key) => optionalBool(args, key));
      const domain = args.domain === undefined ? undefined : (optionalStr(args, "domain") ?? null);
      if (domain !== undefined || joinByDomain !== undefined) {
        const org = await homeOrg();
        if (!org) return toolError("No company yet: finish the first-run setup first.");
        await updateOrg(db, org.id, { domain, autoProvision: joinByDomain, actorIdentityId: caller.identityId });
      }
      if (google !== undefined || entra !== undefined) {
        const current = await signInChoices(db);
        await setSignInChoices(db, { choices: { google: google ?? current.google, entra: entra ?? current.entra }, actorIdentityId: caller.identityId });
      }
      const [switchedOn, org] = await Promise.all([signInChoices(db), homeOrg()]);
      return toolText({ switchedOn, company: org ? { domain: org.domain, joinByDomain: org.autoProvision } : null });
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
        "Each product's AI limits (on or off, calls a day, 30-day spend cap) with what it has used, the limits for " +
        "each person and the whole server (deploymentLimits; plan is what they cannot go above), which model " +
        "answers each of its tiers and whether that vendor's key is set, and the models marked evaluated. Pass app " +
        "for one product (its AI page), or leave it out for every product.",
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
          limits: await resolveAppLimits(db, a).then(({ deployment: _, ...own }) => own),
          spendMicroUsd30d: byApp30.find((row) => row.app === a)?.costMicroUsd ?? 0,
          callsToday: byToday.find((row) => row.app === a)?.calls ?? 0,
          tiers: await loadTierRows(db, a, policy, configured),
          evaluated: evaluated.filter((row) => row.app === a),
          evaluationRequired: EVALUATION_REQUIRED.filter((pair) => pair.app === a),
        })),
      );
      return toolText({ gatewayEnabled: llmGatewayEnabled(stored), deploymentLimits: await resolveDeploymentLimits(db), products: rows });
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
      if (!(CHAT_TIERS as readonly string[]).includes(tier)) throw new BadArgument("tier must be fast, best, realtime, transcribe or speak.");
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
        throw new BadArgument("tier must be fast, best, realtime, transcribe or speak.");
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
        "the gateway refuses that product's calls from the next one. imagesEnabled switches pictures alone, for a " +
        "product offered pictures, as the AI page's Pictures switch does; left out, they stay as they are.",
      inputSchema: {
        type: "object",
        properties: {
          app: PRODUCT_ID,
          enabled: { type: "boolean", description: "false refuses every AI call from this product." },
          dailyCallLimit: { type: "integer", description: "Calls in a rolling day; leave out for the default." },
          monthlySpendLimitUsd: { type: "number", description: "Spend in a rolling 30 days, in dollars; leave out for the default." },
          imagesEnabled: { type: "boolean", description: "Pictures on or off, for a product offered pictures; leave out to keep them as they are." },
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
      const imagesEnabled = optionalBool(args, "imagesEnabled");
      if (imagesEnabled !== undefined && !offersImages(target)) throw new BadArgument(`${target} makes no pictures: leave imagesEnabled out.`);
      await upsertAppLimits(db, {
        app: target,
        enabled,
        dailyCallLimit,
        monthlySpendLimitMicroUsd: spendUsd === null ? null : Math.round(spendUsd * 1_000_000),
        actorIdentityId: caller.identityId,
      });
      if (imagesEnabled !== undefined) await setAppImagesEnabled(db, { app: target, imagesEnabled, actorIdentityId: caller.identityId });
      return toolText(
        enabled
          ? `${target} is enabled: ${dailyCallLimit ?? "default"} calls/day, ${spendUsd === null ? "default spend cap" : `$${spendUsd.toFixed(2)}/30d`}${imagesEnabled === undefined ? "" : imagesEnabled ? ", pictures on" : ", pictures off"}.`
          : `${target} is now disabled: the gateway will refuse its calls.`,
      );
    },
  ),

  write(
    {
      name: "set_ai_deployment_limits",
      title: "Set AI limits for people and the whole server",
      description:
        "Set the AI limits that hold across every product, as AI's Limits form does: a " +
        "person's calls in a rolling day and spend in a rolling 30 days, and the server's total spend in a rolling 30 " +
        "days. A field left out goes back to its default (the plan's limit where the server has one, else 1,000 " +
        "calls and $100 for a person and no total). A value above the plan's limit is refused.",
      inputSchema: {
        type: "object",
        properties: {
          personDailyCallLimit: { type: "integer", description: "A person's calls in a rolling day, across every product." },
          personMonthlySpendLimitUsd: { type: "number", description: "A person's spend in a rolling 30 days, in dollars." },
          totalMonthlySpendLimitUsd: { type: "number", description: "The whole server's spend in a rolling 30 days, in dollars." },
        },
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const micro = (usd: number | undefined) => (usd === undefined ? null : Math.round(usd * 1_000_000));
      await upsertDeploymentLimits(db, {
        personDailyCallLimit: optionalInt(args, "personDailyCallLimit") ?? null,
        personMonthlySpendLimitMicroUsd: micro(optionalNumber(args, "personMonthlySpendLimitUsd")),
        totalMonthlySpendLimitMicroUsd: micro(optionalNumber(args, "totalMonthlySpendLimitUsd")),
        actorIdentityId: caller.identityId,
      });
      return toolText({ saved: true, deploymentLimits: await resolveDeploymentLimits(db) });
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
        "each, how it ended and how long it took, never what was sent or answered; plus the counts by tool " +
        "and person. Filter by period, app, person (idn_…), tool, category or status.",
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
      const [page, tools, people] = await Promise.all([
        pageCalls(db, filters, at(args)),
        toolCounts(db, filters),
        peopleUsage(db, filters),
      ]);
      const callers = await resolveCallers(db, page.rows);
      return toolText({ ...page, callers: plain(callers), tools, people });
    },
  ),

  read(
    {
      name: "list_assistant_controls",
      title: "List assistant controls",
      description:
        "Whether assistants run every tool without asking, and, for an Owner, what is held back from them now " +
        "(Assistants, Held back): connections, people's assistants and tools, per product, and any daily limit.",
      inputSchema: NO_ARGS,
    },
    async (caller) => {
      const [runWithoutAsking, directives] = await Promise.all([
        suiteRunWithoutAsking(db, caller.orgId),
        caller.role === "owner" ? listDirectives(db) : null,
      ]);
      return toolText({ runWithoutAsking, heldBack: directives && standingRules(directives) });
    },
  ),

  write(
    {
      name: "set_assistant_hold",
      title: "Hold an assistant or a tool back, or give it back",
      description:
        "Hold one connection, one person's assistants or one tool back in one product, or give it back. The product " +
        "refuses or accepts the calls again within a minute; the person can still use the product themselves. Kind " +
        "cap limits how many times a day each person's assistants may run one tool (callsPerDay); a new limit replaces the old.",
      inputSchema: {
        type: "object",
        properties: {
          app: { ...APP_ID, description: "The product it applies in." },
          kind: { type: "string", enum: ["connection", "person", "tool", "cap"], description: "What is held back." },
          target: {
            type: "string",
            description: "The connection's keyRef, the person's identityRef or the tool's name, as list_assistant_calls or list_assistant_controls gives it.",
          },
          held: { type: "boolean", description: "true to hold it back, false to give it back." },
          callsPerDay: { type: "integer", minimum: 1, maximum: DAILY_CAP_MAX, description: "The daily limit, only with kind cap and held true." },
          reason: { type: "string", description: "Why, kept with the change (optional)." },
        },
        required: ["app", "kind", "target", "held"],
        additionalProperties: false,
      },
    },
    async (caller, args) => {
      const kind = str(args, "kind");
      if (kind !== "connection" && kind !== "person" && kind !== "tool" && kind !== "cap") throw new BadArgument("kind must be connection, person, tool or cap.");
      const held = optionalBool(args, "held");
      if (held === undefined) throw new BadArgument("held is required.");
      const callsPerDay = optionalInt(args, "callsPerDay");
      const limiting = held && kind === "cap";
      if (limiting && !validDailyCap(callsPerDay)) throw new BadArgument(`callsPerDay is required for a limit: a whole number from 1 to ${DAILY_CAP_MAX}.`);
      if (!limiting && callsPerDay !== undefined) throw new BadArgument("callsPerDay goes only with kind cap and held true.");
      const target = app(args);
      await setHold(db, { kind, app: target, target: str(args, "target"), held, callsPerDay, reason: optionalStr(args, "reason"), actorIdentityId: caller.identityId });
      if (limiting) return toolText(`Limited to ${callsPerDay} a day for each person. ${target} applies it within a minute.`);
      return toolText(held ? `Held back. ${target} refuses it within a minute.` : `Given back. ${target} accepts it again within a minute.`);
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

  // ---------------------------------------------------------------- Events and the activity log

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
      return toolText(enabled ? "Subscription resumed." : "Subscription paused. What happens meanwhile is not sent later.");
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
      const shown = consoleAppIds();
      if (appArg && !shown.includes(appArg)) throw new BadArgument(`app must be one of ${shown.join(", ")}.`);
      const person = optionalStr(args, "person");
      const page = await pageActivityLog(db, at(args), appArg, person && person.length <= 128 ? person : undefined);
      const people = await resolveCallers(db, page.rows.flatMap((row) => (row.app !== "management" && row.actorRef ? [{ app: row.app, identityRef: row.actorRef }] : [])));
      const everyone = person ? await activityPeople(db) : [];
      return toolText({ ...page, callers: plain(people), person: person ? (everyone.find((row) => row.id === person) ?? null) : undefined });
    },
  ),

  read(
    {
      name: "get_home",
      title: "Get Home's figures",
      description:
        "What Home shows: people and agents active, AI spend and calls over 30 days, assistants' calls in the last day, " +
        "the month in every product against last month (deals won and open pipeline, conversations, signatures), the server's disk and memory, last night's backups and " +
        "how many setup items are left (suite_setup lists them).",
      inputSchema: NO_ARGS,
    },
    async (caller) => {
      const [numbers, server, setup, installed, backups] = await Promise.all([
        loadOverviewNumbers(db),
        readServerResources(),
        readSetup(),
        products(),
        controlConfig() ? rememberedControlRead("backups", 60_000).then(backupsView) : null,
      ]);
      return toolText({ numbers, server, setupProblems: setupProblemCount(setup), month: companyMonth(installed, { money: caller.role === "owner" }), backups });
    },
  ),
];
