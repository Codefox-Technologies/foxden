import { sql } from "drizzle-orm";
import { REPLY_WORDS } from "@/lib/outbound/words";
import type { DoNotContactRead, Refusal, RefusalReason, UnlistedKind } from "@codefox/shared/contracts/do-not-contact.ts";
import type { DbOrTx } from "@/lib/db/client";

/**
 * A read: what may be sent is decided by `mailableFor` and outreach's own rules, never by this. A no AI read is told
 * as that (`read_by_ai`), never as the person's own word: AI can be wrong.
 * Counted and not listed: unsubscribes from one topic, companies blocked because they asked, and the noes kept for
 * erased people, which hold no address.
 */
const REASONS: Record<string, RefusalReason> = { unsubscribed: "asked", read_by_ai: "read_by_ai", unverified: "unverified", complained: "complained", bounced: "bounced", manual: "colleague" };

const UNLISTED = ["topics", "companies", "erased"] as const satisfies readonly UnlistedKind[];
const CHANNELS = { all: ["email.marketing", "email.direct"], outreach: ["email.direct"], whatsapp: ["whatsapp"] } as const;

type Row = { channel: keyof typeof CHANNELS; address: string; sequence: string | null; part: boolean; reason: string; source: string; recorded_by: string | null;
  at: Date; lifted_at: Date | null; total: number };
const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);

export async function readDoNotContact(dbx: DbOrTx, limit: number): Promise<DoNotContactRead> {
  const rows = (await dbx.execute(sql`
    WITH replies AS (
      SELECT DISTINCT ON (c.id, m.enrolment_id) c.id AS contact_id, c.normalized_email, m.enrolment_id, m.at, CASE WHEN m.unverified THEN 'unverified' ELSE 'read_by_ai' END AS reason
      FROM outreach_messages m JOIN contacts c ON c.id = m.contact_id OR (m.contact_id IS NULL AND c.normalized_email = lower(m.from_address))
      WHERE m.direction = 'in' AND ((m.kind = 'stop_request' AND m.unverified) OR (m.label = 'left_alone' AND m.labelled_by = 'studio'))
      ORDER BY c.id, m.enrolment_id, m.at DESC
    ), one_sequence AS (
      SELECT e.contact_id, c.normalized_email, e.sequence_id, 'unsubscribed' AS reason, e.stopped_by AS by_id, e.stopped_at AS at
      FROM enrolments e JOIN contacts c ON c.id = e.contact_id
      WHERE e.state = 'stopped' AND e.stop_reason = 'opted_out' AND NOT EXISTS (SELECT 1 FROM replies r WHERE r.contact_id = e.contact_id AND r.at >= e.stopped_at)
      UNION ALL
      SELECT r.contact_id, r.normalized_email, e.sequence_id, r.reason, NULL, r.at FROM replies r LEFT JOIN enrolments e ON e.id = r.enrolment_id
    ), refusals AS (
      SELECT 'all' AS channel, s.normalized_email AS address, NULL::text AS sequence, false AS part, CASE WHEN s.source = 'outreach' AND s.note = ${REPLY_WORDS.aiReadNo} THEN 'read_by_ai' ELSE s.reason END AS reason, s.source, s.created_by AS by_id, s.created_at AS at, s.removed_at AS lifted_at
      FROM suppressions s
      UNION ALL
      SELECT p.channel, c.normalized_email, NULL, false, 'unsubscribed', p.source, p.recorded_by, p.at, NULL
      FROM (SELECT DISTINCT ON (contact_id, channel) * FROM channel_permissions ORDER BY contact_id, channel, at DESC, id DESC) p
        JOIN contacts c ON c.id = p.contact_id
      WHERE p.state IN ('refused', 'withdrawn')
      UNION ALL
      SELECT 'outreach', o.normalized_email, q.name, true, o.reason, 'outreach', o.by_id, o.at, NULL
      FROM one_sequence o LEFT JOIN sequences q ON q.id = o.sequence_id
      WHERE NOT EXISTS (SELECT 1 FROM suppressions s WHERE s.normalized_email = o.normalized_email AND (s.removed_at IS NULL OR s.removed_at >= o.at))
        AND NOT EXISTS (SELECT 1 FROM channel_permissions p WHERE p.contact_id = o.contact_id AND p.at >= o.at)
    )
    SELECT r.channel, r.address, left(r.sequence, 300) AS sequence, r.part, r.reason, r.source, left(coalesce(nullif(u.name, ''), u.email), 300) AS recorded_by,
      r.at, r.lifted_at, (count(*) OVER ())::int AS total
    FROM refusals r LEFT JOIN users u ON u.id = r.by_id
    ORDER BY (r.lifted_at IS NULL) DESC, r.at DESC, r.address LIMIT ${limit}`)) as unknown as Row[];
  const [counts] = (await dbx.execute(sql`
    SELECT (SELECT count(*) FROM erased_noes)::int AS erased, (SELECT count(*) FROM subscriptions WHERE state = 'unsubscribed')::int AS topics,
      (SELECT count(*) FROM outreach_blocked_companies WHERE why = 'asked')::int AS companies`)) as unknown as Array<Record<(typeof UNLISTED)[number], number>>;
  return {
    entries: rows.map((r): Refusal => ({
      channels: [...CHANNELS[r.channel]],
      address: r.address,
      scope: { kind: r.part ? "sequence" : "company", name: r.sequence },
      reason: r.source === "import" ? "import" : (REASONS[r.reason] ?? "unknown"),
      from: r.reason === "fennec" ? "fennec" : r.source === "culpeo" ? "communications" : null,
      recordedBy: r.recorded_by,
      at: iso(r.at), expiresAt: null, liftedAt: iso(r.lifted_at),
    })),
    total: rows[0]?.total ?? 0,
    unlisted: UNLISTED.flatMap((kind) => (counts?.[kind] ? [{ kind, count: counts[kind] }] : [])),
  };
}
