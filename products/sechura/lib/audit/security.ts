import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import type { Id } from "@/lib/core/types";
import { withCommandTx, type Tx } from "@/lib/db/tx";

/**
 * Written in the same transaction as the act it records, so neither can exist without the other.
 * - `kind` is `noun.past_tense_verb`, with its label here; the database checks only the shape.
 * - Without an Actor pass `actorId` and `channel`; with neither, nobody was signed in.
 * - `subjectRef` is never a secret and never an email typed into a sign-in form.
 * - `detail` is flat and small, never content or a secret: a key named like one is refused.
 */
export const SECURITY_EVENT_KINDS = {
  "sign_in.succeeded": "Signed in",
  "sign_in.failed": "A sign-in was refused",
  "reauth.confirmed": "Confirmed it was them",
  "session.signed_out": "Signed out",
  "session.revoked": "Ended someone's sessions",
  "api_key.created": "Created an API key",
  "api_key.revoked": "Revoked an API key",
  "api_key.updated": "Changed an API key",
  "break_glass.set": "Set a break-glass password",
  "break_glass.cleared": "Removed a break-glass password",
  "identity_provider.saved": "Saved a sign-in provider",
  "identity_provider.removed": "Removed a sign-in provider",
  "principal.created": "Added someone",
  "principal.deactivated": "Deactivated someone",
  "principal.reactivated": "Reactivated someone",
  "principal.role_changed": "Changed someone's role",
  "principal.capabilities_changed": "Changed an agent's capabilities",
  "board.owner_changed": "Gave a board a new owner",
  "public_links.enabled": "Turned public links on",
  "public_links.disabled": "Turned public links off",
  "ai.enabled": "Turned AI on",
  "ai.disabled": "Turned AI off",
  "portal.enabled": "Turned the client portal on",
  "portal.disabled": "Turned the client portal off",
  // SCIM's operations are its own record (scim_event); what SCIM does to a person also lands here through
  // the principal commands.
  "oauth_client.registered": "Registered an MCP client",
  "oauth_client.revoked": "Revoked an MCP client",
  "oauth_grant.approved": "Approved an MCP connection",
  "oauth_grant.denied": "Denied an MCP connection",
  // The AI switch is ai.enabled / ai.disabled above; an agent made, deactivated or given a key is
  // principal.* and api_key.*.
  "ai_external_send.enabled": "Let an automation send AI-written text out",
  "ai_external_send.disabled": "Stopped an automation sending AI-written text out",
  "ai_external_send.withdrawn": "An automation's AI send permission ended with a change",
  "ai_email.sent": "Sent an AI-drafted email",
  "ai_email.discarded": "Discarded an AI-drafted email",
  "ai_column.recomputed": "Ran an AI column again on many records",
  "agent_webhook.saved": "Set where an agent's work is posted",
  "agent_webhook.paused": "Paused an agent's webhook",
  "agent_webhook.resumed": "Resumed an agent's webhook",
  "agent_webhook.removed": "Removed an agent's webhook",
  // Irreversible, admins only.
  "record.deleted": "Deleted a record for good",
  "audit.exported": "Exported the audit log",
} as const;

export type SecurityEventKind = keyof typeof SECURITY_EVENT_KINDS;
export type DetailValue = string | number | boolean | null;

export interface SecurityEventInput {
  kind: SecurityEventKind;
  actor?: Actor | null;
  actorId?: Id | null;
  channel?: string | null;
  subjectId?: Id | null;
  subjectRef?: string | null;
  detail?: Record<string, DetailValue>;
  meta?: { ip?: string; userAgent?: string };
  workspaceId?: Id;
}

const MAX_KEYS = 12;
const MAX_TEXT = 200;
const SECRET_KEY = /(secret|password|passphrase|plaintext|credential)/i;

/** Throws on a writer bug. */
export function cleanDetail(detail: Record<string, DetailValue> = {}): Record<string, DetailValue> {
  const entries = Object.entries(detail).filter(([, v]) => v !== undefined);
  if (entries.length > MAX_KEYS) throw new Error(`security_event detail has ${entries.length} keys (at most ${MAX_KEYS})`);
  const out: Record<string, DetailValue> = {};
  for (const [k, v] of entries) {
    if (!/^[a-z][a-zA-Z0-9_]{0,39}$/.test(k)) throw new Error(`security_event detail key "${k}" is not a plain name`);
    if (SECRET_KEY.test(k)) throw new Error(`security_event detail key "${k}" looks like a secret; never record one`);
    if (v !== null && typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean")
      throw new Error(`security_event detail "${k}" must be a string, number, boolean or null`);
    out[k] = typeof v === "string" ? v.slice(0, MAX_TEXT) : v;
  }
  return out;
}

export async function recordSecurityEvent(tx: Tx, e: SecurityEventInput): Promise<void> {
  if (!(e.kind in SECURITY_EVENT_KINDS)) throw new Error(`unknown security_event kind ${e.kind}`);
  const actorId = e.actor?.principal.id ?? e.actorId ?? null;
  const channel = e.actor?.channel ?? e.channel ?? null;
  const ws = e.workspaceId ?? e.actor?.principal.workspaceId ?? null;
  const who = actorId ?? e.subjectId ?? null;
  const detail = JSON.stringify(cleanDetail(e.detail));
  await tx.execute(sql`
    INSERT INTO security_event (workspace_id, kind, actor_id, channel, subject_id, subject_ref, detail, ip, user_agent)
    SELECT w.id, ${e.kind}, ${actorId}, ${channel}, ${e.subjectId ?? null}, ${e.subjectRef?.slice(0, MAX_TEXT) || null}, ${detail}::jsonb,
           ${e.meta?.ip?.slice(0, 64) ?? null}, ${e.meta?.userAgent?.slice(0, 300) ?? null}
    FROM (SELECT COALESCE(
      ${ws}::uuid,
      (SELECT workspace_id FROM principal WHERE id = ${who}::uuid),
      (SELECT id FROM workspace ORDER BY created_at LIMIT 1)) AS id) w
    WHERE w.id IS NOT NULL`);
}

/**
 * In a transaction of its own, for a refusal that has none. Best effort: under the maintenance fence, or
 * with the database down, the refusal still answers.
 */
export async function recordSecurityEventNow(e: SecurityEventInput): Promise<void> {
  try {
    await withCommandTx((tx) => recordSecurityEvent(tx, e));
  } catch (err) {
    console.warn(`[audit] ${e.kind} not recorded: ${(err as Error).message}`);
  }
}
