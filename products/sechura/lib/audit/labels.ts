import { enumParam, textParam } from "@codefox/shared/list/params.ts";
import type { Id } from "@/lib/core/types";
import { isUuid } from "@/lib/ids";
import { AUDIT_CHANNELS, AUDIT_PERIODS, AUDIT_SOURCES, type AuditEventView, type AuditFilter, type AuditPeriod, type AuditSource } from "./read";
import { SECURITY_EVENT_KINDS } from "./security";

export const SOURCE_LABELS: Record<AuditSource, string> = {
  security: "Sign-in and access", records: "Records", config: "Configuration", approvals: "Approvals",
  automations: "Automations", secrets: "Secrets", public_links: "Public links", scim: "Directory (SCIM)",
  ai: "AI", teams: "Teams",
};

export const CHANNEL_LABELS: Record<(typeof AUDIT_CHANNELS)[number], string> = {
  ui: "App", api_key: "API key", oauth: "OAuth", suite: "Codefox", agent: "Agent", automation: "Automation",
  internal: "System", public: "Public link", scim: "SCIM", portal: "Client portal", link: "Emailed approval link",
};

export const PERIOD_LABELS: Record<AuditPeriod, string> = {
  "24h": "Last 24 hours", "7d": "Last 7 days", "30d": "Last 30 days", "90d": "Last 90 days", "1y": "Last year",
};

const ACTIONS: Record<string, string> = {
  "record.created": "Created a record",
  "record.updated": "Changed a record",
  "record.stage_changed": "Moved a record to a stage",
  "record.moved_board": "Moved a record to another board",
  "record.archived": "Archived a record",
  "record.restored": "Restored a record",
  "record.linked": "Linked a record",
  "record.unlinked": "Unlinked a record",
  "record.reparented": "Changed a record's parent",
  "record.commented": "Posted an update",
  "record.comment_changed": "Edited or deleted an update",
  "record.converted": "Converted a record's field",
  "record.time_logged": "Logged time",
  "record.reordered": "Moved a record in its board's order",
  "config.proposed": "Proposed a change",
  "config.approved": "Approved a change",
  "config.applied": "Applied a change",
  "approval.requested": "Asked for an approval",
  "secret.reveal": "Revealed a secret",
  "secret.rotate": "Rotated a secret",
  "secret.set": "Set a secret",
  "secret.create": "Created a secret",
  "public_link.created": "Shared a public link",
  "public_link.revoked": "Revoked a public link",
  "public_link.opened": "Someone opened a public link",
  "scim.users.list": "SCIM listed people",
  "scim.users.get": "SCIM read someone",
  "scim.groups.list": "SCIM listed teams",
  "scim.groups.get": "SCIM read a team",
  "scim.user.create": "SCIM added someone",
  "scim.user.adopt": "SCIM took on someone already here",
  "scim.user.update": "SCIM changed someone",
  "scim.user.deactivate": "SCIM deactivated someone",
  "scim.user.reactivate": "SCIM reactivated someone",
  "scim.user.delete": "SCIM removed someone (deactivated, never deleted)",
  "scim.group.create": "SCIM added a team",
  "scim.group.update": "SCIM changed a team",
  "scim.group.delete": "SCIM archived a team",
  "scim.token.mint": "Created a SCIM token",
  "scim.token.revoke": "Revoked a SCIM token",
  "scim.token.refused": "A SCIM token was refused",
  "ai.called": "Called the AI model",
  "ai.refused": "AI calls were refused before anything was sent",
  "team.created": "Created a team",
  "team.renamed": "Renamed a team",
  "team.archived": "Archived a team",
  "team.restored": "Restored a team",
  "team.member_added": "Added someone to a team",
  "team.member_removed": "Removed someone from a team",
  ...SECURITY_EVENT_KINDS,
};

const VOTES: Record<string, string> = { approve: "Approved", reject: "Rejected", comment: "Commented on an approval" };
const EFFECTS: Record<string, string> = {
  send_email: "Sent an email", call_webhook: "Called a webhook", notify: "Sent a notification",
  send_form: "Sent a form", create_signature_document: "Sent a document for signature",
};

/** The sentence an event reads as. Unknown actions read as their key. */
export function actionLabel(e: Pick<AuditEventView, "action" | "detail">): string {
  if (e.action === "approval.voted") return VOTES[String(e.detail.decision)] ?? "Decided an approval";
  if (e.action === "effect.sent") return EFFECTS[String(e.detail.action)] ?? "An automation sent something";
  return ACTIONS[e.action] ?? e.action;
}

const RISKS: Record<string, string> = { additive_safe: "adds something new", behavioural: "changes how things work", destructive: "removes or converts data" };
const AI_FEATURES: Record<string, string> = { column: "an AI column", step: "an AI step", assistant: "the assistant" };
const plain = (v: string | number | boolean | null): string => (v === true ? "yes" : v === false ? "no" : String(v).replace(/_/g, " "));
const several = (n: number, one: string): string => `${n.toLocaleString("en-GB")} ${one}${n === 1 ? "" : "s"}`;
/** Null says nothing. Anything not listed reads as its key and value. */
const DETAILS: Record<string, (v: string | number | boolean | null) => string | null> = {
  risk: (v) => RISKS[String(v)] ?? plain(v),
  changes: (v) => (Number(v) > 0 ? several(Number(v), "change") : null),
  revision: (v) => `revision ${v}`,
  rollback: (v) => (v ? "an undo" : null),
  board: (v) => `on ${v}`,
  cause: (v) => `by ${plain(v)}`,
  person: (v) => String(v),
  record: (v) => String(v),
  method: (v) => `with ${METHOD_LABELS[String(v)] ?? plain(v)}`,
  reason: (v) => REASONS[String(v)] ?? plain(v),
  label: (v) => `“${v}”`,
  feature: (v) => AI_FEATURES[String(v)] ?? plain(v),
  attempts: (v) => (Number(v) > 1 ? several(Number(v), "attempt") : null),
  outcome: (v) => plain(v),
  state: (v) => plain(v),
  // Kept for the export: a browser's own string says nothing to a reader.
  userAgent: () => null,
};

export function detailWords(detail: AuditEventView["detail"]): string {
  const said = Object.entries(detail).filter(([, v]) => v !== null && v !== "")
    .map(([k, v]) => (DETAILS[k] ? DETAILS[k](v) : `${k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ").toLowerCase()} ${plain(v)}`))
    .filter(Boolean).join(", ");
  return said.charAt(0).toUpperCase() + said.slice(1);
}

/** For the exported file's column. */
export function detailText(detail: AuditEventView["detail"]): string {
  return Object.entries(detail).filter(([, v]) => v !== null && v !== "").map(([k, v]) => `${k}: ${v}`).join(" · ");
}

export interface AuditQuery {
  filter: AuditFilter;
  cursor: string | undefined;
  /** The filters as the URL carries them. */
  values: { source: string; actor: string; channel: string; period: string };
}

/** Unknown or repeated values are simply no filter. */
export function auditQuery(sp: Record<string, unknown>, now: Date = new Date()): AuditQuery {
  const source = enumParam(sp.source, AUDIT_SOURCES);
  const channel = enumParam(sp.channel, AUDIT_CHANNELS);
  const period = enumParam(sp.period, Object.keys(AUDIT_PERIODS) as AuditPeriod[]);
  const actorRaw = textParam(sp.actor);
  const actor: Id | undefined = actorRaw && isUuid(actorRaw) ? actorRaw : undefined;
  return {
    filter: {
      ...(source ? { source } : {}), ...(channel ? { channel } : {}), ...(actor ? { actorId: actor } : {}),
      ...(period ? { since: new Date(now.getTime() - AUDIT_PERIODS[period] * 86_400_000) } : {}),
    },
    cursor: textParam(sp.cursor),
    values: { source: source ?? "", actor: actor ?? "", channel: channel ?? "", period: period ?? "" },
  };
}

const OWN: Record<string, string> = {
  "sign_in.succeeded": "Signed in", "sign_in.failed": "A sign-in was refused", "reauth.confirmed": "Confirmed it was you",
  "session.signed_out": "Signed out", "session.revoked": "A session was ended", "api_key.created": "API key created",
  "api_key.revoked": "API key revoked", "api_key.updated": "API key changed", "break_glass.set": "Break-glass password set",
  "break_glass.cleared": "Break-glass password removed",
};
export const ownActionLabel = (action: string): string => OWN[action] ?? action;

export const METHOD_LABELS: Record<string, string> = {
  google: "Google", magic_link: "an email link", oidc: "single sign-on", entra: "Microsoft", password: "the break-glass password",
  codefox: "Codefox",
};

const REASONS: Record<string, string> = {
  wrong_password: "wrong password", locked: "locked after too many wrong passwords", reauth_mismatch: "another account was used to confirm",
  ended_by_owner: "you ended it", deactivated: "the account was deactivated", made_guest: "they became a guest", claims: "the provider's answer wasn't accepted", no_account: "no account",
  account_disabled: "the account can't sign in", other_identity: "another Codefox identity already signs in as this account",
};

/** One plain line for your own event's details: how, why, which key. */
export function ownDetailText(d: Record<string, string | number | boolean | null>): string {
  const parts: string[] = [];
  if (typeof d.method === "string") parts.push(`with ${METHOD_LABELS[d.method] ?? d.method}`);
  if (typeof d.reason === "string") parts.push(REASONS[d.reason] ?? d.reason.replace(/_/g, " "));
  if (typeof d.label === "string") parts.push(`“${d.label}”`);
  if (typeof d.scope === "string") parts.push(d.scope === "read" ? "read only" : "read and write");
  if (typeof d.selfApplyAdditive === "boolean") parts.push(d.selfApplyAdditive ? "self-apply on" : "self-apply off");
  return parts.join(" · ");
}
