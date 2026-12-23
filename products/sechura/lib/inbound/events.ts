import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { capabilitiesOf } from "@/lib/access/capabilities";
import type { Id } from "@/lib/core/types";
import { one, rows, toDate, withCommandTx, type Tx } from "@/lib/db/tx";
import { defineRecurring } from "@/lib/jobs/recurring";

/**
 * An inbound event carries whatever an outsider sent. Only admins (never a machine channel) list or read
 * it; anyone else gets an empty list, and `not_found` for an id, byte-identical to one that never existed.
 * Its content reaches records only through an automation the admins published, and run views never show
 * it.
 */

export interface InboundEventView {
  id: Id; source: string; channel: string; externalId: string; correlation: string[];
  payload: unknown; contractVersion: number; receivedAt: Date; expiresAt: Date;
}

const isAdmin = (a: Actor) => capabilitiesOf(a).has("config.approve");

interface Row { id: Id; source: string; channel: string; external_id: string; correlation: string[]; payload: unknown; contract_version: number; received_at: unknown; expires_at: unknown }
const view = (r: Row): InboundEventView => ({
  id: r.id, source: r.source, channel: r.channel, externalId: r.external_id, correlation: r.correlation, payload: r.payload,
  contractVersion: r.contract_version, receivedAt: toDate(r.received_at)!, expiresAt: toDate(r.expires_at)!,
});

export async function listInboundEvents(tx: Tx, actor: Actor, opts: { channel?: string; limit?: number } = {}): Promise<InboundEventView[]> {
  if (!isAdmin(actor)) return [];
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const r = await rows<Row>(tx, sql`
    SELECT * FROM inbound_event WHERE workspace_id = ${actor.principal.workspaceId}
      ${opts.channel ? sql`AND channel = ${opts.channel}` : sql``}
    ORDER BY received_at DESC, id DESC LIMIT ${limit}`);
  return r.map(view);
}

const FIELD = /^[a-z_][a-z0-9_]{0,62}$/;
const scalar = (v: unknown) => v === null || typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && v.length <= 10_000);

/**
 * Flat: a webhook's top-level scalar body keys; an email's from, from_name, subject, text, message_id,
 * in_reply_to, to; plus `endpoint` / `mailbox`, `inbound_event_id`, `received_at`. An expired event offers
 * nothing, and an expression that reads it fails.
 */
export async function triggerFieldsOf(tx: Tx, workspaceId: Id, inboundEventId: Id): Promise<Record<string, unknown>> {
  const r = await one<{ source: string; payload: Record<string, unknown> }>(tx, sql`
    SELECT source, payload FROM inbound_event WHERE id = ${inboundEventId} AND workspace_id = ${workspaceId}`);
  if (!r) return {};
  const p = r.payload;
  const base = { inbound_event_id: inboundEventId, received_at: p.receivedAt ?? null };
  if (r.source === "email") {
    const from = p.from as { address: string; name: string | null } | null;
    return {
      ...base, mailbox: p.mailbox, from: from?.address ?? null, from_name: from?.name ?? null, subject: p.subject, text: p.text,
      message_id: p.messageId, in_reply_to: p.inReplyTo, to: Array.isArray(p.to) ? (p.to as string[]).join(", ") : null,
    };
  }
  const out: Record<string, unknown> = { ...base, endpoint: p.endpoint ?? null };
  const body = (p.body ?? {}) as Record<string, unknown>;
  for (const [k, v] of Object.entries(body)) {
    // The suite's contracts use camelCase, which the expression grammar can't spell, so a suite event's keys
    // are read in snake_case.
    const key = r.source === "suite" ? k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`) : k;
    if (FIELD.test(key) && scalar(v) && !(key in out)) out[key] = v;
  }
  return out;
}

/**
 * For a run's `for_each over: { trigger }`. Null once the event has expired or for another workspace's id.
 * Run-internal: no reader surface returns it.
 */
export async function inboundPayloadOf(tx: Tx, workspaceId: Id, inboundEventId: Id): Promise<unknown | null> {
  const r = await one<{ payload: unknown }>(tx, sql`
    SELECT payload FROM inbound_event WHERE id = ${inboundEventId} AND workspace_id = ${workspaceId} AND source IN ('webhook','suite')`);
  return r ? r.payload : null;
}

export const PURGE_EVERY_MS = 60 * 60_000;

/** Events past their 30-day horizon, and Mailgun tokens past their window. */
export async function purgeInbound(): Promise<{ events: number; tokens: number }> {
  return withCommandTx(async (tx) => {
    const ev = await rows(tx, sql`
      DELETE FROM inbound_event WHERE id IN (SELECT id FROM inbound_event WHERE expires_at < now() LIMIT 5000) RETURNING id`);
    const tok = await rows(tx, sql`DELETE FROM mailgun_token WHERE expires_at < now() RETURNING token`);
    return { events: ev.length, tokens: tok.length };
  });
}

defineRecurring({ kind: "inbound.purge", everyMs: PURGE_EVERY_MS, run: async () => { await purgeInbound(); } });
