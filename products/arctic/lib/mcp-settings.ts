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
  getOrgBranding,
  orgBotIdentity,
  resolveOrgWorkspace,
  setOrgBranding,
  validateBotImage,
  validateBotName,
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
import { inbox, inboxConn } from "./notifications";
import { integrationsView, organizationView, recapEmailRoute } from "./settings-handlers";
import { installWideRefusal } from "./playground-limits";
import { PLAYGROUND_INSTALL_REFUSAL, PLAYGROUND_NOTETAKER_REFUSAL, playgroundOn } from "./playground";

/**
 * Every write goes through the validator and setter the settings page uses, and reads the caller's current
 * membership first (`adminRefusal`), never a remembered role. An image is only described (`imageSummary`):
 * sending it back would fill the client's context. An upload is base64 or a `data:` URL, never an address to
 * fetch, so nothing rendered later comes from an origin a tenant can change.
 */

/**
 * Whitespace is stripped because base64 in a tool call is often line-wrapped. Anything else passes through, so
 * the validator writes the error.
 */
function asDataUrl(value: unknown, mimeType: unknown): unknown {
  if (typeof value !== "string") return value;
  const compact = value.replace(/\s+/g, "");
  if (!compact) return null; // "" means "back to the default".
  if (compact.startsWith("data:")) return compact;
  if (typeof mimeType !== "string" || !mimeType.trim()) return compact;
  return `data:${mimeType.trim().toLowerCase()};base64,${compact}`;
}

/**
 * The validator's sentence names the form's field, so it is relabelled with the tool's parameter, and says
 * that nothing was saved.
 */
function invalid(param: string, error: string, how?: string): McpToolResult {
  return errorResult(`Invalid ${param}: ${error}.${how ? ` ${how}` : ""} Nothing was saved; fix it and call again.`);
}

interface ImageSummary {
  set: boolean;
  mimeType?: string;
  bytes?: number;
}

/** For a reader that must not be handed the image itself. */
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
    // Admin's to set, so read-only here.
    workspace: { productName: workspace.productName, byline: workspace.byline, logo: imageSummary(workspace.markImage) },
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
    organization: {
      ...(await organizationView(session)),
      sharingLevels: VISIBILITY_ORDER,
      canEdit: admin,
    },
    myCalendar: calendar.ok ? {
      connected: !!connection,
      provider: connection?.provider ?? null,
      autoJoinRule: connection?.autoJoinRule ?? "none",
      // Null: this user has never been asked, which reads as "nobody but me".
      autoShareRule: connection?.autoShareRule ?? null,
      account: connection?.googleEmail ?? null,
      managed: connection ? isOrgCalendar(connection) : false,
      lastSyncedAt: connection?.lastSyncedAt ?? null,
      needsReconnect: !!connection?.needsReconnectAt,
      grantedScopes: connection?.grantedScopes ?? [],
      providersOffered: configuredProviders(),
      canEdit: true,
    } : { connected: null, error: calendar.error },
    recapEmail: await recapEmailRoute(session).then((r) => r.json()),
    notifications: await inbox.preferences(inboxConn(), ctx.userId),
    integrations: await integrationsView(ctx.orgId),
    // For admins only: a member is told it exists and that they cannot see it. On the playground only its
    // operators, because every user there is the admin of a workspace.
    install: admin && !installWideRefusal(ctx)
      ? { canEdit: true, fields: configStatus() }
      : {
          canEdit: false,
          note: admin ? PLAYGROUND_INSTALL_REFUSAL : "Install configuration is visible to organization managers only.",
        },
  });
};

/** A single-tenant install has a default org id but no row until somebody signs in. */
async function ensureOrgRow(ctx: McpAuthCtx): Promise<void> {
  // A playground workspace was made at sign-in; the email's domain would file a stray org.
  if (playgroundOn()) return;
  const domain = domainOf(ctx.email);
  if (domain) await ensureOrg(domain).catch(() => {});
}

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

/** Typed by `ConfigGroup`, so a new group fails the build until it has words here. */
const CONFIG_GROUP_WORDS: Record<ConfigGroup, string> = {
  notetaker: "the bot's Google sign-in, video and recording notice",
  auth: "sign-in label, support address and external membership",
  agent: "name, chat",
};

/** The keys' help is in get_settings, not here: a description is sent to every client on every connect. */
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
  // Before the catalogue: a key the server alone decides is not in it, and the caller is told where it is set.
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
 * Not part of `get_settings`, because it probes every bot instance over the network. The same `/health` probe
 * as dispatch.
 */
const getFleetHealthTool: Handler = async (ctx) => {
  const refusal = (await adminRefusal(ctx, "read the notetaker fleet's status")) ?? installWideRefusal(ctx);
  if (refusal) return errorResult(refusal);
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
        "across the fleet, plus `server`: about how many bots this server could run with nothing else busy, " +
        "what limits it, how that compares with the fleet's size (a suggestion; it changes nothing), and " +
        "`now`: the free memory and how many more meetings could start this minute. " +
        "Organization managers only. Kept out of get_settings because it probes " +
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
