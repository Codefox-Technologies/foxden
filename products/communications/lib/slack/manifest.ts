import template from "./app-manifest.json";

// The Slack app Culpeo offers to create (spec §8), generated from one committed template, app-manifest.json. Slack
// states manifests contain no secure information (Appendix A §1).

// Slack's limit on a description (Appendix A §1).
const DESCRIPTION_MAX = 140;

/**
 * Interactivity stays on in both, or Slack sends nothing when a card's button is pressed. Token rotation stays off:
 * it is irreversible.
 */
export function createSlackAppUrl(transport: "http" | "socket", baseUrl: string): string {
  const { origin, host } = new URL(baseUrl);
  const http = transport === "http";
  const description = `Customer conversations from Culpeo at ${host}: one thread each, and replies in it reach the visitor.`;
  const manifest = {
    ...template,
    display_information: {
      ...template.display_information,
      description: description.length <= DESCRIPTION_MAX ? description : `${description.slice(0, DESCRIPTION_MAX - 1).trimEnd()}…`,
    },
    settings: {
      ...template.settings,
      event_subscriptions: { ...(http ? { request_url: `${origin}/api/slack/events` } : {}), bot_events: template.settings.event_subscriptions.bot_events },
      interactivity: { is_enabled: true, ...(http ? { request_url: `${origin}/api/slack/interactivity` } : {}) },
      socket_mode_enabled: !http,
    },
  };
  return `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(manifest))}`;
}
