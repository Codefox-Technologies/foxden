import { sql } from "drizzle-orm";
import { customerCallSql, fennecLinkOnSql, neverSendSql } from "@/lib/calls/customer";
import { env, type Env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import type { FennecContact } from "@/lib/db/schema/fennec";
import { soleContact } from "@/lib/fennec/lookup";

/**
 * What the suite hears of one call: one reading for the `cape.call.ended` event and Library's read, so they never disagree. It runs
 * inside the decision that closes the call, so nothing here imports the engine and every lookup is by the interaction's own keys.
 * A customer's call only, and never its number. Two people on one number is never a guess. `orgId` is set only while the client's
 * Fennec link is on and for a call that closed after it went on; once told, `announcedOrgId` is the organisation it was told under,
 * whatever the link does after. A number on the "never send to AI" list is never told as ended nor read by Library, whose pages AI
 * reads; its deletion is still told, as that only takes a copy away.
 */
export interface CallFacts {
  id: string;
  tenantId: string;
  clientId: string;
  direction: "inbound" | "outbound";
  startedAt: Date;
  closedAt: Date | null;
  customer: boolean;
  fennecContactId: string | null;
  /** The organisation a call not told yet would be told under now (the link's rule), or null. */
  orgId: string | null;
  /** The organisation it was told under (`interactions.suite_org_id`), or null: never told. */
  announcedOrgId: string | null;
  /** The organisation its client's Fennec link names now, on or off, or null with no link. */
  linkOrgNow: string | null;
  neverSend: boolean;
  transcript: boolean;
  notes: boolean;
}

export async function callFacts(q: DbOrTx, interactionId: string, e: Env = env()): Promise<CallFacts | null> {
  const [r] = await q.execute<{ id: string; tenant_id: string; client_id: string; direction: "inbound" | "outbound"; started_at: Date; closed_at: Date | null;
    customer: boolean; att_source: string | null; att_source_ref: string | null; matches: FennecContact[] | null; link_org_id: string | null;
    announced_org_id: string | null; link_org_now: string | null; never_send: boolean; transcript: boolean; notes: boolean }>(sql`
    SELECT i.id, i.tenant_id, i.client_id, i.direction, i.started_at, i.closed_at, i.suite_org_id AS announced_org_id,
      (${customerCallSql(e.CAPE_TEST_ONLY_SELF_DIAL_E164 ?? null)}) AS customer,
      att.source AS att_source, att.source_ref AS att_source_ref,
      (SELECT m.matches FROM contact_matches m WHERE m.client_id = i.client_id AND m.e164 = cn.e164) AS matches,
      (SELECT f.org_id FROM fennec_links f WHERE f.client_id = i.client_id AND ${fennecLinkOnSql}) AS link_org_id,
      (SELECT f.org_id FROM fennec_links f WHERE f.client_id = i.client_id) AS link_org_now,
      ${neverSendSql} AS never_send,
      EXISTS (SELECT 1 FROM transcripts t WHERE t.interaction_id = i.id AND t.deleted_at IS NULL) AS transcript,
      (EXISTS (SELECT 1 FROM wrapup_notes n WHERE n.interaction_id = i.id AND NULLIF(n.note, '') IS NOT NULL)
        -- Through the transcripts' index and the one analysis per transcript: this runs inside the engine's decision.
        OR EXISTS (SELECT 1 FROM transcripts t JOIN call_analyses a ON a.transcript_id = t.id
          WHERE t.interaction_id = i.id AND t.deleted_at IS NULL AND a.deleted_at IS NULL AND a.summary IS NOT NULL)) AS notes
    FROM interactions i
    LEFT JOIN caller_numbers cn ON cn.interaction_id = i.id
    LEFT JOIN LATERAL (SELECT a.source, a.source_ref FROM outbound_attempts a WHERE a.interaction_id = i.id ORDER BY a.created_at DESC LIMIT 1) att ON TRUE
    WHERE i.id = ${interactionId}`);
  if (!r) return null;
  return {
    id: r.id, tenantId: r.tenant_id, clientId: r.client_id, direction: r.direction, startedAt: new Date(r.started_at),
    closedAt: r.closed_at ? new Date(r.closed_at) : null, customer: r.customer,
    // Only an id ever leaves: anything else is no reference, never a field the event or the read would refuse whole.
    fennecContactId: idShaped(r.att_source === "fennec" ? r.att_source_ref : soleContact(r.matches)?.contactId ?? null),
    orgId: r.link_org_id || null, announcedOrgId: r.announced_org_id, linkOrgNow: r.link_org_now || null, neverSend: r.never_send,
    transcript: r.transcript, notes: r.notes,
  };
}

const idShaped = (v: string | null): string | null => (v && /^[A-Za-z0-9_.:-]{1,120}$/.test(v) ? v : null);

export const durationSec = (f: Pick<CallFacts, "startedAt" | "closedAt">): number =>
  f.closedAt ? Math.max(0, Math.round((f.closedAt.getTime() - f.startedAt.getTime()) / 1000)) : 0;

