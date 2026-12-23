/**
 * "Try again" only for 5xx, where trying again can help; an unknown refusal says to look before trying again.
 * Client-safe.
 */
import { CUSTOMERS, PHONE } from "@/lib/place-names";

const WORDS: Record<string, string> = {
  last_admin: "This is the last active manager. Make another active user a manager before changing this account.",
  agent_member_only: "An agent is always the lowest member role: it cannot be made a team lead or a manager.",
  exists: "A user with this email already exists. If they never accepted their invitation, use New invite link on their row below.",
  not_invited: "This person has already signed in, or is deactivated, so there’s no invitation to renew.",
  on_call: "This agent is on a call. Wait for the call to end before forcing them offline.",
  already_offline: "This agent is already offline. The list has been refreshed.",
  rate_limited: "Too many tries in a minute. Wait a moment and try again.",
  stale_version: "Someone else changed this since you opened it. Refresh, then make your change again.",
  processing: "This list is still being read. Archive it once it has finished.",
  archived: "This is already archived. Refresh to see it.",
  not_configured: `${CUSTOMERS} isn’t set up on this server, so a link can’t be switched on or kept on. Whoever runs the server connects it first, or switch the link off to change it.`,
  // Both are returned for no client line as well as for more than one.
  queue_ambiguous: "This screen can’t tell which queue to change: this instance has no client line yet, or more than one.",
  client_ambiguous: "This screen can’t tell which client line to change: this instance has none yet, or more than one.",
  tenant_ambiguous: `This instance has no organisation set up yet, or more than one, so this page can’t tell which to show. On a new install, start ${PHONE}’s engine once: it sets the organisation up.`,
  // A dated override before the weekly hours exist would make an always-open week, with outbound on all day.
  hours_not_set: "Save the weekly hours first: a dated override changes a schedule, and there isn’t one yet.",
  cross_origin: `This page’s address doesn’t match the server’s, so the change was refused. Open ${PHONE} at its usual address and try again.`,
};

export function adminRefusal(status: number, code: string | undefined, body: Record<string, unknown>): string {
  if (status === 401) return "You are signed out. Sign in again to continue.";
  if (status === 403 && code !== "cross_origin") return "You do not have permission to use this screen.";
  if (typeof body.message === "string" && body.message) return body.message;
  if (code && WORDS[code]) return WORDS[code];
  if (status === 400) return "Check the highlighted fields and try again.";
  if (status === 404) return "That is no longer there. Refresh the page to see what is.";
  if (status >= 500) return "The request failed. Please try again.";
  return "That change wasn’t made. Refresh the page and check before trying again.";
}
