import { sql } from "drizzle-orm";
import { customerCallSql, fennecLinkOnSql, neverSendSql } from "@/lib/calls/customer";
import { env, type Env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import type { FennecContact } from "@/lib/db/schema/fennec";
import { soleContact } from "@/lib/fennec/lookup";

/**
 * What the suite hears of one call (H14): the facts `cape.call.ended` carries (lib/suite-events/calls.ts, inside the
 * engine's decision, so nothing here imports the engine) and the reading Library's read starts from
 * (lib/library/call.ts). One reading for both, so the event and the read never disagree about whose call it is or who
 * was on it. Every lookup is by the interaction's own keys and indexes: it runs in the decision that closes the call.
 *
 * - **A customer's call only** (`customerCallSql`, the rule Fennec's deliveries use).
 * - **The other party as Cape holds them:** the Fennec contact a click-to-call named, else the number's one match in
 *   the cache the ringing card fills; two people on one number is never a guess (R2), and the number never leaves.
 * - **Whose call it is** in the suite: for a call not told yet (`orgId`), the organisation its client's Fennec link
 *   names (Settings → Fennec, whose default is this instance's own), only while that link is on and only for a call that
 *   closed after it went on (`fennecLinkOnSql`, the rule Fennec's deliveries join on); otherwise none, and the call is
 *   never told to the suite: the client's switch is what lets its new calls leave Cape. Once told (`announcedOrgId`,
 *   `interactions.suite_org_id`, written with its `cape.call.ended`), the organisation it was told under, whatever the
 *   link does after: switching a client off stops new calls, and never takes back what Library already filed. Changing
 *   the organisation the link names does: what was told under the old one is told deleted (`announceLinkOrgChanged`,
 *   lib/suite-events/calls.ts) and no longer read (`linkOrgNow`).
 * - **Whether its number is on the "never send to AI" list** (`neverSendSql`, the fragment the AI pipeline's `judge`
 *   reads it with): such a call is never told as ended nor read by Library, whose pages AI reads (pending the
 *   founder's ruling, the list's name is taken at its word). Its deletion is still told: that only takes a copy away;
 *   and adding a number tells each of its calls already told as deleted (`announceNeverSend`, lib/suite-events/calls.ts).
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
    // Click-to-call names its contact; otherwise the number's one match (as `completedEvent` reads it for Fennec). Only an
    // id ever leaves: anything else is no reference, never a field the event or the read would refuse whole.
    fennecContactId: idShaped(r.att_source === "fennec" ? r.att_source_ref : soleContact(r.matches)?.contactId ?? null),
    orgId: r.link_org_id || null, announcedOrgId: r.announced_org_id, linkOrgNow: r.link_org_now || null, neverSend: r.never_send,
    transcript: r.transcript, notes: r.notes,
  };
}

const idShaped = (v: string | null): string | null => (v && /^[A-Za-z0-9_.:-]{1,120}$/.test(v) ? v : null);

/** Whole seconds from start to end, never below nought. */
export const durationSec = (f: Pick<CallFacts, "startedAt" | "closedAt">): number =>
  f.closedAt ? Math.max(0, Math.round((f.closedAt.getTime() - f.startedAt.getTime()) / 1000)) : 0;

