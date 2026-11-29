// What staff read for a Slack delivery's state, kind and last error code. The codes are the stored vocabulary
// (lib/slack/direct.ts, lib/slack/outbox.ts); none of them is ever shown raw.

const ERRORS: Record<string, string> = {
  rate_limited: "Slack asked Culpeo to slow down",
  ratelimited: "Slack asked Culpeo to slow down",
  ambiguous: "Slack didn't answer in time",
  network: "Culpeo couldn't reach Slack",
  no_service: "the webhook was removed",
  no_service_id: "the webhook was removed",
  no_active_hooks: "the webhook was removed",
  no_team: "the workspace is gone",
  team_disabled: "the workspace is disabled",
  invalid_token: "the webhook was revoked",
  channel_is_archived: "the channel was archived",
  channel_not_found: "the channel was deleted",
  action_prohibited: "a manager blocked it",
  unreadable: "this server can't read the stored Slack secret",
  delivery_off: "Slack delivery was turned off",
  discarded: "discarded",
  invalid_payload: "Slack refused the message",
  invalid_layout: "the message broke a Slack limit",
  render_failed: "the message couldn't be built",
  // The Slack app (slice 2).
  invalid_auth: "Slack no longer accepts the app's token",
  not_authed: "Slack no longer accepts the app's token",
  account_inactive: "the app was uninstalled",
  token_revoked: "the app's token was revoked",
  token_expired: "the app's token expired",
  missing_scope: "the app lacks a permission Culpeo needs",
  not_in_channel: "the app isn't in the channel",
  no_permission: "the app isn't in the channel",
  is_archived: "the channel was archived",
  is_inactive: "the channel was archived",
  restricted_action: "a workspace setting stops apps posting there",
  channel_missing: "the channel needs a Check",
  disconnected: "Slack was disconnected",
  content_changed: "the inbox switched to metadata only",
  no_thread: "the conversation has no thread",
  already_open: "the thread was already open",
  message_not_found: "the message was deleted in Slack",
  cant_update_message: "Slack wouldn't update the card",
};

export function slackErrorWords(code: string | null | undefined): string {
  if (!code) return "";
  if (ERRORS[code]) return ERRORS[code];
  if (code.startsWith("restricted_action")) return ERRORS.restricted_action!;
  if (/^http_5\d\d$/.test(code)) return "Slack had an error";
  if (/^http_\d{3}$/.test(code)) return `Slack answered ${code.slice(5)}`;
  return code.replaceAll("_", " ");
}

const STATES: Record<string, string> = {
  pending: "Waiting",
  sending: "Sending",
  failed: "Retrying",
  held: "Held",
  dead: "Not sent",
  sent: "Sent",
  cancelled: "Cancelled",
};

export function slackStateWords(state: string): string {
  return STATES[state] ?? state;
}

const KINDS: Record<string, string> = {
  webhook_notice: "Notice",
  test: "Test notice",
  thread_open: "New thread",
  transcript: "Conversation so far",
  message: "Message",
  note: "Note",
  handoff: "Handoff",
  resolved: "Resolved",
  reopened: "Reopened",
  card: "Card update",
  // Slice 3: the line posted back to a Slack author whose message was not sent to the visitor.
  refusal: "Not-sent notice",
};

export function slackKindWords(kind: string): string {
  return KINDS[kind] ?? kind.replaceAll("_", " ");
}
