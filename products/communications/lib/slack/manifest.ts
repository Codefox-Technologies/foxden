import template from "./app-manifest.json";

// The Slack app manifests Culpeo offers to create (spec §8), generated from one committed template,
// app-manifest.json, which the suite CLI will import as text too (slice 7), so the product and the CLI cannot drift.
// Slack states manifests contain no secure information (Appendix A §1). Slice 1 offered the notifications-only
// variant, slice 2 the full app over HTTPS, slice 6 the same app with Socket Mode — all three from the same file.
//
// The template is the one file §14's open question for counsel touches: if counsel says no, it and the create
// buttons that read it go.

export type ManifestVariant = "notifications" | "app" | "socket";

export const DEFAULT_APP_NAME = "Culpeo Agent";
const NAME_MAX = 35;
const DESCRIPTION_MAX = 140;

// Slack's limits (Appendix A §1): a name of at most 35 characters, a description of at most 140.
function appName(name: string | undefined): string {
  const trimmed = (name ?? "").replace(/\s+/g, " ").trim();
  return (trimmed || DEFAULT_APP_NAME).slice(0, NAME_MAX).trim();
}

function cut(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Notifications only: incoming webhooks on, no events and no interactivity, and one scope, `incoming-webhook`, so the
 * app can do nothing but post where an admin adds a webhook. Slack refuses a manifest with a bot scope and no bot user
 * ("Oauth requires bot_user"), so it carries one, named like the app. That scope is what Slack's
 * install asks for to create a webhook (it "triggers a user-facing channel picker in the OAuth 2.0 installation
 * sequence", Appendix A §6). The 21 October walk created the app with no scope at all, but only through Slack's
 * "Create Anyway" warning for a manifest that asks for nothing (Appendix B), so the manifest names the one it uses.
 */
export function notificationsManifest(input: { origin: string; name?: string }): Record<string, unknown> {
  const host = new URL(input.origin).host;
  return {
    _metadata: template._metadata,
    display_information: {
      name: appName(input.name),
      description: cut(`Notices from Culpeo at ${host} when a customer conversation needs people.`, DESCRIPTION_MAX),
    },
    features: { bot_user: { display_name: botName(appName(input.name)), always_online: false } },
    oauth_config: { scopes: { bot: ["incoming-webhook"] } },
    settings: {
      incoming_webhooks: { incoming_webhooks_enabled: true },
      org_deploy_enabled: template.settings.org_deploy_enabled,
      socket_mode_enabled: false,
      token_rotation_enabled: template.settings.token_rotation_enabled,
    },
  };
}

// The bot's display name, which Slack shows on every post: the app's name as typed, without the punctuation Slack's
// App Home refuses in it (anything but apostrophes and periods; hyphens it takes from a manifest). The manifest
// reference's "a-z, 0-9, -, _ and ." is the username's rule: Slack took "Culpeo Agent"
// (Appendix B). appName's 35 characters keep it under Slack's 80.
function botName(name: string): string {
  return name.replace(/[^\p{L}\p{N}\s'.-]+/gu, " ").replace(/\s+/g, " ").trim() || DEFAULT_APP_NAME;
}

/** Why the full app cannot be offered for this origin, or null when it can. */
export function appManifestRefusal(origin: string): string | null {
  return new URL(origin).protocol === "https:"
    ? null
    : "Slack sends events only to an https:// address, and this instance's BASE_URL is http://. Create the Socket Mode app instead: the worker opens the connection to Slack itself.";
}

/**
 * The full app (§8), events over HTTPS: a bot with the template's scopes, the two Request URLs on this instance's
 * own origin, message events from public and private channels, interactivity on. Token rotation stays off: it is
 * optional and irreversible, and tokens without it do not expire. Refused for an http:// origin, where Slack would
 * never deliver an event.
 */
export function appManifest(input: { origin: string; name?: string }): Record<string, unknown> {
  const refusal = appManifestRefusal(input.origin);
  if (refusal) throw new Error(refusal);
  const origin = new URL(input.origin).origin;
  const host = new URL(origin).host;
  const name = appName(input.name);
  return {
    _metadata: template._metadata,
    display_information: {
      name,
      description: cut(`Customer conversations from Culpeo at ${host}: one thread each, and replies in it reach the visitor.`, DESCRIPTION_MAX),
    },
    features: { bot_user: { display_name: botName(name), always_online: template.features.bot_user.always_online } },
    oauth_config: { scopes: { bot: [...template.oauth_config.scopes.bot], bot_optional: [...template.oauth_config.scopes.bot_optional] } },
    settings: {
      event_subscriptions: { request_url: `${origin}/api/slack/events`, bot_events: [...template.settings.event_subscriptions.bot_events] },
      interactivity: { is_enabled: true, request_url: `${origin}/api/slack/interactivity` },
      org_deploy_enabled: template.settings.org_deploy_enabled,
      socket_mode_enabled: false,
      token_rotation_enabled: template.settings.token_rotation_enabled,
    },
  };
}

/**
 * The same app with Socket Mode instead of Request URLs (§5.7, slice 6): the bot and scopes are the full app's, and
 * the two URLs are simply absent — with `socket_mode_enabled` Slack delivers events and interactive payloads over a
 * socket the worker opens, so there is nothing to verify and no address to be reachable at.
 *
 * Offered on any origin, http:// included, which is the whole point of the transport. Interactivity stays enabled:
 * without it Slack sends no payload when a card's button is pressed, socket or not.
 *
 * After Create the operator still has one step the HTTPS app does not need: an app-level token (Basic Information ›
 * App-Level Tokens) with `connections:write`. A manifest cannot mint one (Appendix A §1).
 */
export function socketManifest(input: { origin: string; name?: string }): Record<string, unknown> {
  const host = new URL(input.origin).host;
  const name = appName(input.name);
  return {
    _metadata: template._metadata,
    display_information: {
      name,
      description: cut(`Customer conversations from Culpeo at ${host}: one thread each, and replies in it reach the visitor.`, DESCRIPTION_MAX),
    },
    features: { bot_user: { display_name: botName(name), always_online: template.features.bot_user.always_online } },
    oauth_config: { scopes: { bot: [...template.oauth_config.scopes.bot], bot_optional: [...template.oauth_config.scopes.bot_optional] } },
    settings: {
      event_subscriptions: { bot_events: [...template.settings.event_subscriptions.bot_events] },
      interactivity: { is_enabled: true },
      org_deploy_enabled: template.settings.org_deploy_enabled,
      socket_mode_enabled: true,
      token_rotation_enabled: template.settings.token_rotation_enabled,
    },
  };
}

/** Slack's create-from-manifest page with the manifest filled in; the admin picks a workspace and presses Create. */
export function createAppLink(manifest: Record<string, unknown>): string {
  return `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(manifest))}`;
}

export function manifestFor(variant: ManifestVariant, input: { origin: string; name?: string }): { manifest: Record<string, unknown>; createUrl: string } {
  const manifest = variant === "app" ? appManifest(input) : variant === "socket" ? socketManifest(input) : notificationsManifest(input);
  return { manifest, createUrl: createAppLink(manifest) };
}
