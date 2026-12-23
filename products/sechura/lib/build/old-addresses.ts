/**
 * The one table of old addresses, for bookmarks and links in mail already sent: a removed page adds a row
 * here, never a page that only redirects. First match wins.
 */
const to = (source: string, destination: string) => ({ source, destination, permanent: false });

export const OLD_ADDRESSES = [
  ...["/my-work", "/inbox", "/approvals", "/sla", "/v/:id"].map((a) => to(a, "/")),
  to("/portal/approvals", "/portal"),
  to("/b/:board/columns", "/b/:board"),
  to("/automations/review/:id", "/settings/changes"),
  to("/automations/:key/edit", "/automations/:key?change"),
  to("/settings", "/settings/security"),
  ...["/config", "/config/agents", "/config/agents/:id", "/config/portable", "/config/portable/:id"].map((a) => to(a, "/settings/changes")),
  ...["/config/calendars", "/config/ai", "/settings/about", "/settings/connect"].map((a) => to(a, "/settings/workspace")),
  to("/config/roles", "/settings/teams"),
  to("/config/public-links", "/settings/sharing"),
  to("/config/email", "/settings/webhooks"),
  to("/config/recurrence", "/automations"),
  to("/config/fields", "/"),
  to("/config/templates", "/templates"),
  to("/settings/api-keys", "/settings/security"),
  to("/settings/scim", "/settings/people"),
  to("/config/:path*", "/settings/:path*"),
];
