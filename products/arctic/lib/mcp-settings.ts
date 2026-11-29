import "server-only";
import { isVisibility, VISIBILITY_ORDER, type Visibility } from "@codefox/shared/access";
import { brand } from "./brand";
import { activeProvider } from "./bot";
import { fleetHealth } from "./bot/fleet";
import {
  CONFIG_FIELDS,
  CONFIG_KEYS,
  configField,
  configLockIssue,
  configValueIssue,
  type ConfigGroup,
} from "./app-config-core";
import { configStatus, setConfig } from "./app-config";
import {
  setCalendarAutoJoinRule,
  setCalendarAutoShareRule,
} from "./db";
import {
  ORG_BOT_IMAGE_MAX_BYTES,
  ORG_BOT_IMAGE_TYPES,
  ORG_BOT_NAME_MAX,
  ORG_BYLINE_MAX,
  ORG_BYLINE_NONE,
  ORG_MARK_IMAGE_MAX_BYTES,
  ORG_MARK_IMAGE_TYPES,
  ORG_PRODUCT_NAME_MAX,
  getOrgBranding,
  orgBotIdentity,
  resolveOrgWorkspace,
  setOrgBranding,
  validateBotImage,
  validateBotName,
  validateMarkImage,
  validateOrgByline,
  validateProductName,
} from "./org-brand";
import { setOrgDefaultSharing } from "./org-settings";
import { recordActivity } from "./activity";
import { domainOf, ensureOrg } from "./tenancy";
import {
  AUTO_JOIN_RULES,
  AUTO_JOIN_RULE_META,
  AUTO_SHARE_RULES,
  AUTO_SHARE_RULE_META,
  type AutoJoinRule,
  type AutoShareRule,
} from "./types";
import type { McpAuthCtx } from "./mcp-suite-token";
import type { McpToolResult, McpToolset } from "./mcp-server";
import { adminRefusal, callerAccess, errorResult, jsonResult, readMyCalendar, sessionOf, type Handler } from "./mcp-kit";
import { configuredProviders, isOrgCalendar } from "./calendar-provider";
import { preferencesOf } from "./notifications";
import { integrationsView, organizationView, recapEmailRoute } from "./settings-handlers";
import { installWideRefusal } from "./playground-limits";
import { PLAYGROUND_INSTALL_REFUSAL, PLAYGROUND_NOTETAKER_REFUSAL, playgroundOn } from "./playground";

/**
 * The configuration half of /api/mcp — read every setting this install has,
 * and write the ones the caller is allowed to write.
 *
 * The meeting tools next door (lib/mcp-tools.ts) let an agent answer questions
 * about what happened. These let it SET THE INSTANCE UP: name the workspace,
 * upload the logo and the notetaker's face, pick the transcription backend,
 * paste a provider key, decide who a new meeting is visible to, choose which
 * calendar meetings the bot joins. Standing a client's install up used to mean
 * eleven fields typed into six settings pages by whoever had the browser open.
 *
 * Three rules hold the surface together:
 *
 *  - **Nothing here re-implements a rule.** Every write goes through the same
 *    validator and the same setter the settings page POSTs to —
 *    `validateMarkImage` + `setOrgBranding`, `configField` + `setConfig`,
 *    `isVisibility` + `setOrgDefaultSharing`. A cap that moves in org-brand.ts
 *    moves here with it, and an MCP client cannot store a value the browser
 *    would have refused.
 *
 *  - **Admin is re-read, not remembered.** `McpAuthCtx.role` is read when the
 *    call is authenticated; every write below still resolves the caller's
 *    CURRENT membership first (`adminRefusal`), so the rule does not depend on
 *    how the context was built. The reads are unchanged: they
 *    tell you what you may set, which is only useful if it is current too.
 *
 *  - **Images go out as facts about an image, never as the image.** A logo is
 *    a data: URL of up to 256 KB and the bot tile up to 512 KB; handing those
 *    back from `get_settings` would spend a megabyte of a client's context on
 *    base64 nobody reads. `imageSummary` reports type, size and origin
 *    instead — enough to say "the logo is a 41 KB PNG", which is the question.
 *
 * Uploading works the way an agent can actually do it: a base64 string plus
 * its `*_mime_type`, or a whole `data:` URL when the caller already has one.
 * There is deliberately no "fetch this http URL" form — `validateRasterDataUrl`
 * exists precisely so the bytes are decided once, here, by an authenticated
 * admin, and nothing the app or the bot later renders is fetched from an
 * origin a tenant can re-point.
 */

/**
 * base64 (+ its mime type) or a data: URL → the data: URL the validators take.
 *
 * Whitespace is stripped because a base64 blob that travelled through a tool
 * call is routinely line-wrapped, and `validateRasterDataUrl`'s charset is
 * strict. Anything else is passed through untouched so the validator — not
 * this function — produces the error message the caller reads.
 */
function asDataUrl(value: unknown, mimeType: unknown): unknown {
  if (typeof value !== "string") return value;
  const compact = value.replace(/\s+/g, "");
  if (!compact) return null; // "" means "back to the default", same as the form
  if (compact.startsWith("data:")) return compact;
  if (typeof mimeType !== "string" || !mimeType.trim()) return compact;
  return `data:${mimeType.trim().toLowerCase()};base64,${compact}`;
}

/**
 * A validator's sentence (written for the settings form, so it names the form's
 * field) re-labelled with the tool parameter the caller actually sent, plus the
 * fact an agent needs most: nothing was saved, so fixing the value and calling
 * again is safe.
 */
function invalid(param: string, error: string, how?: string): McpToolResult {
  return errorResult(`Invalid ${param}: ${error}.${how ? ` ${how}` : ""} Nothing was saved; fix it and call again.`);
}

interface ImageSummary {
  set: boolean;
  mimeType?: string;
  bytes?: number;
}

/** What an image IS, for a reader that must not be handed the image itself. */
function imageSummary(dataUrl: string | null | undefined): ImageSummary {
  if (!dataUrl) return { set: false };
  const match = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl);
  if (!match) return { set: true };
  return {
    set: true,
    mimeType: match[1],
    bytes: Buffer.from(match[2], "base64").length,
  };
}

const getSettingsTool: Handler = async (ctx) => {
  const { admin } = await callerAccess(ctx);
  const session = { ...sessionOf(ctx), role: admin ? ("admin" as const) : ("member" as const) };
  const row = await getOrgBranding(ctx.orgId);
  const workspace = resolveOrgWorkspace(row, brand());
  const notetaker = await orgBotIdentity(ctx.orgId);
  const calendar = await readMyCalendar(ctx);
  const connection = calendar.ok ? calendar.connection : null;

  return jsonResult({
    you: { email: ctx.email, role: admin ? "admin" : "member" },
    workspace: {
      productName: workspace.productName,
      byline: workspace.byline,
      bylineMode: workspace.bylineMode,
      logo: imageSummary(workspace.markImage),
      custom: workspace.custom,
      defaults: { productName: workspace.defaults.productName, byline: workspace.defaults.byline },
      updatedAt: row?.updatedAt ?? null,
      updatedBy: row?.updatedBy ?? null,
      canEdit: admin,
      limits: {
        nameMax: ORG_PRODUCT_NAME_MAX,
        bylineMax: ORG_BYLINE_MAX,
        logoMaxBytes: ORG_MARK_IMAGE_MAX_BYTES,
        logoTypes: ORG_MARK_IMAGE_TYPES,
      },
    },
    notetaker: {
      botName: notetaker.botName,
      defaultBotName: notetaker.defaultBotName,
      picture: imageSummary(notetaker.botImage),
      custom: notetaker.custom,
      canEdit: admin,
      limits: {
        nameMax: ORG_BOT_NAME_MAX,
        pictureMaxBytes: ORG_BOT_IMAGE_MAX_BYTES,
        pictureTypes: ORG_BOT_IMAGE_TYPES,
      },
    },
    // Settings → Company, as its route reads it (name, Admin's hold on it, member count, defaults).
    organization: {
      ...(await organizationView(session)),
      sharingLevels: VISIBILITY_ORDER,
      canEdit: admin,
    },
    myCalendar: calendar.ok ? {
      connected: !!connection,
      provider: connection?.provider ?? null,
      autoJoinRule: connection?.autoJoinRule ?? "none",
      // Null is a real answer-state: this user has never been asked who their
      // imported meetings are visible to, which reads as "nobody but me".
      autoShareRule: connection?.autoShareRule ?? null,
      // The rest of Settings → Calendar connection (GET /api/calendar).
      account: connection?.googleEmail ?? null,
      managed: connection ? isOrgCalendar(connection) : false,
      lastSyncedAt: connection?.lastSyncedAt ?? null,
      needsReconnect: !!connection?.needsReconnectAt,
      grantedScopes: connection?.grantedScopes ?? [],
      providersOffered: configuredProviders(),
      canEdit: true,
    } : { connected: null, error: calendar.error },
    // Your recap email switches (Settings → Recap email), and your bell's topics (Settings → Notifications).
    recapEmail: await recapEmailRoute(session).then((r) => r.json()),
    notifications: await preferencesOf(ctx.userId),
    // Which integrations this install has wired (the app's own setup read, GET /api/config).
    integrations: await integrationsView(ctx.orgId),
    // Install configuration is operator information — which model, which STT
    // provider, which domains may sign in, and which keys are set. A member is
    // told it exists and that they cannot see it, rather than being handed the
    // shape of the install's credentials.
    // On the playground (lib/playground.ts) only its operators: every user
    // there is the admin of a workspace, none of them of the box.
    install: admin && !installWideRefusal(ctx)
      ? { canEdit: true, fields: configStatus() }
      : {
          canEdit: false,
          note: admin ? PLAYGROUND_INSTALL_REFUSAL : "Install configuration is visible to organization managers only.",
        },
  });
};

/**
 * The org row may not exist yet: a single-tenant install resolves a default org
 * id without ever signing anyone in, and `organizations` is written at sign-in.
 * Same call the settings routes make, for the same reason.
 */
async function ensureOrgRow(ctx: McpAuthCtx): Promise<void> {
  // A playground workspace was made at sign-in, under a domain of its own; the
  // email's domain would file a stray org for every gmail.com address.
  if (playgroundOn()) return;
  const domain = domainOf(ctx.email);
  if (domain) await ensureOrg(domain).catch(() => {});
}

const setWorkspaceBrandingTool: Handler = async (ctx, args) => {
  if (playgroundOn()) return errorResult(`${PLAYGROUND_NOTETAKER_REFUSAL} Nothing was saved; retrying will not help.`);
  const refusal = await adminRefusal(ctx, "change the workspace branding");
  if (refusal) return errorResult(refusal);

  const patch: { productName?: string | null; markImage?: string | null; byline?: string | null } = {};
  let sets = false;

  if (args.product_name !== undefined) {
    const result = validateProductName(args.product_name);
    if (!result.ok) return invalid("product_name", result.error);
    patch.productName = result.value;
    sets = true;
  }
  if (args.logo !== undefined) {
    const result = validateMarkImage(asDataUrl(args.logo, args.logo_mime_type));
    if (!result.ok) {
      return invalid(
        "logo",
        result.error,
        `Send base64 with logo_mime_type (${ORG_MARK_IMAGE_TYPES.join(", ")}) or a complete data: URL.`
      );
    }
    patch.markImage = result.value;
    sets = true;
  }
  if (args.byline !== undefined) {
    const result = validateOrgByline(args.byline);
    if (!result.ok) return invalid("byline", result.error);
    patch.byline = result.value;
    sets = true;
  }
  if (!sets) {
    return errorResult(
      "Nothing to set: send product_name, logo, byline, or any combination (null resets one). " +
        "get_settings → workspace shows the current values and limits."
    );
  }

  await ensureOrgRow(ctx);
  const row = await setOrgBranding(ctx.orgId, patch, ctx.email);
  await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "brand.changed", subjectType: "organization", subjectId: ctx.orgId });
  const workspace = resolveOrgWorkspace(row, brand());
  return jsonResult({
    saved: Object.keys(patch),
    workspace: {
      productName: workspace.productName,
      byline: workspace.byline,
      bylineMode: workspace.bylineMode,
      logo: imageSummary(workspace.markImage),
      custom: workspace.custom,
    },
  });
};

const setNotetakerTool: Handler = async (ctx, args) => {
  if (playgroundOn()) return errorResult(`${PLAYGROUND_NOTETAKER_REFUSAL} Nothing was saved; retrying will not help.`);
  const refusal = await adminRefusal(ctx, "change the notetaker");
  if (refusal) return errorResult(refusal);

  const patch: { botName?: string | null; botImage?: string | null } = {};
  let sets = false;

  if (args.bot_name !== undefined) {
    const result = validateBotName(args.bot_name);
    if (!result.ok) return invalid("bot_name", result.error);
    patch.botName = result.value;
    sets = true;
  }
  if (args.picture !== undefined) {
    const result = validateBotImage(asDataUrl(args.picture, args.picture_mime_type));
    if (!result.ok) {
      return invalid(
        "picture",
        result.error,
        `Send base64 with picture_mime_type (${ORG_BOT_IMAGE_TYPES.join(", ")}) or a complete data: URL.`
      );
    }
    patch.botImage = result.value;
    sets = true;
  }
  if (!sets) {
    return errorResult(
      "Nothing to set: send bot_name, picture, or both (null resets one). " +
        "get_settings → notetaker shows the current values and limits."
    );
  }

  await ensureOrgRow(ctx);
  await setOrgBranding(ctx.orgId, patch, ctx.email);
  await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "notetaker.changed", subjectType: "organization", subjectId: ctx.orgId });
  const identity = await orgBotIdentity(ctx.orgId);
  return jsonResult({
    saved: Object.keys(patch),
    notetaker: {
      botName: identity.botName,
      picture: imageSummary(identity.botImage),
      custom: identity.custom,
    },
  });
};

const setSharingDefaultTool: Handler = async (ctx, args) => {
  const refusal = await adminRefusal(ctx, "change the organization's default sharing level");
  if (refusal) return errorResult(refusal);
  const level = args.default_sharing;
  if (!isVisibility(level)) {
    return errorResult(`default_sharing must be one of: ${VISIBILITY_ORDER.join(", ")}. Nothing was saved.`);
  }
  const saved = await setOrgDefaultSharing(ctx.orgId, level as Visibility, ctx.email);
  await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "company.default_sharing_changed", subjectType: "organization", subjectId: ctx.orgId });
  return jsonResult({ organization: saved });
};

/**
 * What each config group covers, in a description's words. Typed by
 * `ConfigGroup`, so a new group fails the build until it is described here.
 */
const CONFIG_GROUP_WORDS: Record<ConfigGroup, string> = {
  notetaker: "the bot's Google sign-in, video and recording notice",
  auth: "sign-in label, support address and external membership",
  agent: "name, chat",
};

/**
 * `set_install_config`'s description. It used to carry every key's help inline
 * — 21 keys, several thousand characters of every client's context on every
 * connect. The per-key help now travels where it is needed: the `key` enum
 * names every key (so it is still documented and accepted by construction from
 * CONFIG_FIELDS), and get_settings → install.fields carries each key's label,
 * help, options and current source.
 */
export function installConfigToolDescription(): string {
  const groups = [...new Set(CONFIG_FIELDS.map((f) => f.group))]
    .map((g) => `${g} (${CONFIG_GROUP_WORDS[g]})`)
    .join("; ");
  return (
    "Set one install-wide setting, overriding the environment the container started with. " +
    'Organization managers only. value "x" saves it; "" turns it off (still overriding); null resets ' +
    `it to the environment's value. Groups: ${groups}. The key enum lists every key; ` +
    "get_settings → install.fields gives each key's help, options and current source. " +
    "Secrets are write-only."
  );
}

const setInstallConfigTool: Handler = async (ctx, args) => {
  const refusal = (await adminRefusal(ctx, "change install configuration")) ?? installWideRefusal(ctx);
  if (refusal) return errorResult(refusal);

  const key = typeof args.key === "string" ? args.key.trim() : "";
  // Before the catalogue: a key the server alone decides (sign-in, mail) is
  // not in it, and a client that still holds the older key list is told
  // where the value is set instead of that the key is unknown.
  const locked = configLockIssue(key, process.env);
  if (locked) return errorResult(`${locked} Nothing was saved.`);
  const field = configField(key);
  if (!field) {
    return errorResult(
      `Unknown setting: ${key.slice(0, 80) || "(none given)"}. key must be one of: ${CONFIG_KEYS.join(", ")}. ` +
        "get_settings → install.fields explains each one."
    );
  }
  if (args.value !== null && typeof args.value !== "string") {
    return errorResult(
      `value for ${key} must be a string, "" to turn it off, or null to reset it to the environment's value.`
    );
  }
  const value = args.value === null ? null : (args.value as string).trim();
  if (field.options && value !== null && !field.options.includes(value)) {
    return errorResult(
      `value for ${key} must be one of: ${field.options.filter(Boolean).join(", ")}` +
        `${field.options.includes("") ? ', or "" for off' : ""}, or null to reset it. Nothing was saved.`
    );
  }
  const issue = configValueIssue(key, value);
  if (issue) return invalid(`value for ${key}`, issue.replace(/\.$/, ""));

  await setConfig(key, value);
  await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "server.settings_changed", subjectType: "server", subjectId: null });
  const saved = configStatus().find((f) => f.key === key);
  return jsonResult({ saved: key, field: saved });
};

/**
 * The fleet, as its own tool — the second gap the note left open.
 *
 * It was excluded from `get_settings` because "a configuration read should not
 * block on it", and that reasoning survives: this probes every bot instance
 * over the network, so it belongs behind its own call that a caller makes when
 * they want to wait for it. Read-only, and the same `/health` probe dispatch
 * uses, so it reports exactly the state routing sees and takes no action.
 */
const getFleetHealthTool: Handler = async (ctx) => {
  const refusal = (await adminRefusal(ctx, "read the notetaker fleet's status")) ?? installWideRefusal(ctx);
  if (refusal) return errorResult(refusal);
  // Demo mode has no fleet to report — say so rather than probing nothing.
  if (activeProvider() === "simulated") {
    return jsonResult({ provider: "simulated", note: "This install runs simulated notetakers; there is no fleet to probe." });
  }
  return jsonResult({ provider: "selfhosted", ...(await fleetHealth()) });
};

const setMyCalendarRulesTool: Handler = async (ctx, args) => {
  const calendar = await readMyCalendar(ctx);
  if (!calendar.ok) return errorResult(calendar.error);
  if (!calendar.connection) {
    return errorResult(
      "No calendar is connected to your account, so there are no rules to set. connect_calendar " +
        "starts a connection (the person finishes it in their browser). " +
        "get_settings → myCalendar.connected shows when one is."
    );
  }

  const saved: string[] = [];
  if (args.auto_join_rule !== undefined) {
    const rule = args.auto_join_rule;
    if (!AUTO_JOIN_RULES.includes(rule as AutoJoinRule)) {
      return errorResult(`auto_join_rule must be one of: ${AUTO_JOIN_RULES.join(", ")}. Nothing was saved.`);
    }
    await setCalendarAutoJoinRule(ctx.userId, rule as AutoJoinRule);
    saved.push("auto_join_rule");
  }
  if (args.auto_share_rule !== undefined) {
    const rule = args.auto_share_rule;
    if (!AUTO_SHARE_RULES.includes(rule as AutoShareRule)) {
      return errorResult(
        `auto_share_rule must be one of: ${AUTO_SHARE_RULES.join(", ")}.` +
          (saved.length ? ` auto_join_rule was already saved.` : " Nothing was saved.")
      );
    }
    await setCalendarAutoShareRule(ctx.userId, rule as AutoShareRule);
    saved.push("auto_share_rule");
  }
  if (saved.length === 0) {
    return errorResult(
      `Nothing to set: send auto_join_rule (${AUTO_JOIN_RULES.join(", ")}), auto_share_rule ` +
        `(${AUTO_SHARE_RULES.join(", ")}), or both.`
    );
  }

  // The rules are saved; a failed read-back only costs the echo.
  const after = await readMyCalendar(ctx);
  const afterConn = after.ok ? after.connection : null;
  return jsonResult({
    saved,
    myCalendar: {
      autoJoinRule: afterConn?.autoJoinRule ?? null,
      autoShareRule: afterConn?.autoShareRule ?? null,
    },
  });
};

const ruleOptions = (meta: Record<string, { label: string; description: string }>): string =>
  Object.entries(meta)
    .map(([value, m]) => `${value} (${m.description.toLowerCase()})`)
    .join("; ");

export const settingsToolset: McpToolset = [
  {
    def: {
      name: "get_settings",
      title: "Get settings",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        `Read how this install is configured: the workspace name, logo and attribution; ` +
        "the notetaker's name and camera picture; the organization's default sharing level; your " +
        "own calendar connection and its auto-join and auto-share rules, your recap email and bell topics, " +
        "which integrations are wired up; and, for a manager, every install setting " +
        "with its current source (a saved value, the environment, or unset). Each section carries " +
        "`canEdit` and the limits a write must satisfy. Images are reported as type and size, " +
        "not as bytes.",
      inputSchema: { type: "object", properties: {} },
    },
    handler: getSettingsTool,
  },
  {
    def: {
      name: "set_workspace_branding",
      title: "Set workspace branding",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Set what this organization's own people see: the workspace name (in the sidebar, the " +
        "browser tab and every share email), the logo, and the attribution line under the " +
        "wordmark. Organization managers only. A field you leave out is untouched; null (or an " +
        `empty string) puts it back to the install default; byline "${ORG_BYLINE_NONE}" hides ` +
        "attribution entirely. " +
        `Upload the logo as base64 with logo_mime_type (${ORG_MARK_IMAGE_TYPES.join(", ")}, under ` +
        `${Math.round(ORG_MARK_IMAGE_MAX_BYTES / 1024)} KB decoded), or as a complete data: URL.`,
      inputSchema: {
        type: "object",
        properties: {
          product_name: {
            type: ["string", "null"],
            description: `Workspace name, ${ORG_PRODUCT_NAME_MAX} characters or fewer. Null resets to the install name.`,
          },
          logo: {
            type: ["string", "null"],
            description: "Logo as base64 image data, or a complete data: URL. Null removes it.",
          },
          logo_mime_type: {
            type: "string",
            enum: [...ORG_MARK_IMAGE_TYPES],
            description: "Type of the base64 in `logo`. Not needed when `logo` is a data: URL.",
          },
          byline: {
            type: ["string", "null"],
            description: `Attribution line, ${ORG_BYLINE_MAX} characters or fewer. "${ORG_BYLINE_NONE}" hides it; null inherits the install's.`,
          },
        },
      },
    },
    handler: setWorkspaceBrandingTool,
  },
  {
    def: {
      name: "set_notetaker",
      title: "Set the notetaker's identity",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Set what a participant on the other side of a call sees: the name the bot joins with " +
        "and the picture on its camera tile. Organization managers only, because it is what a " +
        "customer sees. A field you leave out is untouched; null (or an empty string) goes back " +
        "to the install default. " +
        `Upload the picture as base64 with picture_mime_type (${ORG_BOT_IMAGE_TYPES.join(", ")}, ` +
        `under ${Math.round(ORG_BOT_IMAGE_MAX_BYTES / 1024)} KB decoded), or as a complete data: URL.`,
      inputSchema: {
        type: "object",
        properties: {
          bot_name: {
            type: ["string", "null"],
            description: `Name in the attendee list, ${ORG_BOT_NAME_MAX} characters or fewer. Null resets it.`,
          },
          picture: {
            type: ["string", "null"],
            description: "Camera-tile picture as base64 image data, or a complete data: URL. Null removes it.",
          },
          picture_mime_type: {
            type: "string",
            enum: [...ORG_BOT_IMAGE_TYPES],
            description: "Type of the base64 in `picture`. Not needed when `picture` is a data: URL.",
          },
        },
      },
    },
    handler: setNotetakerTool,
  },
  {
    def: {
      name: "set_sharing_default",
      title: "Set the default sharing level",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Set the visibility a newly recorded meeting starts at when nothing else decides: " +
        "'org' (everyone in the organization), 'admins' (managers only) or 'private' (its owner " +
        "only). Organization managers only. Existing meetings keep the level they already have.",
      inputSchema: {
        type: "object",
        properties: {
          default_sharing: {
            type: "string",
            enum: [...VISIBILITY_ORDER],
            description: "The level a new meeting starts at",
          },
        },
        required: ["default_sharing"],
      },
    },
    handler: setSharingDefaultTool,
  },
  {
    def: {
      name: "set_install_config",
      title: "Set an install setting",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      confirm: { arg: "key" },
      description: installConfigToolDescription(),
      inputSchema: {
        type: "object",
        properties: {
          key: {
            type: "string",
            enum: [...CONFIG_KEYS],
            description:
              "Which setting to write, one key per call. get_settings → install.fields has each key's " +
              "help, allowed options and whether it is a secret.",
          },
          value: {
            type: ["string", "null"],
            description: "The value to save, an empty string to turn it off, or null to reset it to the environment's.",
          },
        },
        required: ["key", "value"],
      },
    },
    handler: setInstallConfigTool,
  },
  {
    def: {
      name: "get_fleet_health",
      title: "Get notetaker fleet health",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Check whether the notetaker service is up and how many meetings could start right now: every bot " +
        "instance with whether it is reachable and healthy, and the free slots and capacity " +
        "across the fleet, plus `server`: about how many bots this server's CPU and memory can run at " +
        "once, what limits it, and how that compares with the fleet's size (a suggestion; it changes " +
        "nothing). Organization managers only. Kept out of get_settings because it probes " +
        "the instances over the network: call it when you want to wait for that answer.",
      inputSchema: { type: "object", properties: {} },
    },
    handler: getFleetHealthTool,
  },
  {
    def: {
      name: "set_my_calendar_rules",
      title: "Set my calendar rules",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Set your OWN connected calendar's two rules: which meetings the notetaker joins by " +
        "itself, and who imported meetings are visible to. Nobody else's are touched, and no " +
        "manager role is needed. The share rule is applied as meetings are imported, so changing " +
        "it never re-decides a meeting already recorded. Each parameter lists its values; " +
        "get_settings → myCalendar shows the current ones.",
      inputSchema: {
        type: "object",
        properties: {
          auto_join_rule: {
            type: "string",
            enum: [...AUTO_JOIN_RULES],
            description: `Which calendar meetings the notetaker joins on its own: ${ruleOptions(AUTO_JOIN_RULE_META)}`,
          },
          auto_share_rule: {
            type: "string",
            enum: [...AUTO_SHARE_RULES],
            description: `Who imported meetings are shared with as they arrive: ${ruleOptions(AUTO_SHARE_RULE_META)}`,
          },
        },
      },
    },
    handler: setMyCalendarRulesTool,
  },
];
