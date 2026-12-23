import { sql } from "drizzle-orm";
import type { DoNotContactRead, Refusal, RefusalReason } from "@codefox/shared/contracts/do-not-contact.ts";
import { db } from "@/lib/db/client";

/**
 * A read: the admission decides a dial, never this. A "no" on a call stands until a later call brings a recorded
 * "yes", as the admission reads it.
 */
const REASONS: Record<string, RefusalReason> = { objection: "asked", "tenant-block": "colleague", registry: "registry", import: "import" };

type Row = { channel: "phone" | "phone.sales"; e164: string; scope: string; scope_name: string | null; source: string; recorded_by: string | null;
  at: Date; expires_at: Date | null; lifted_at: Date | null; total: number };
const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);

export async function readDoNotContact(limit: number): Promise<DoNotContactRead> {
  // `workspace` only where one server holds several: with one, the tenant is the company.
  const rows = await db.execute<Row>(sql`
    WITH refusals AS (
      SELECT 'phone' AS channel, s.e164, s.scope, COALESCE(c.name, p.name, CASE WHEN s.scope = 'tenant' THEN t.name END) AS scope_name, s.source,
        s.added_by AS by_id, s.effective_at AS at, s.expires_at, s.removed_at AS lifted_at
      FROM suppression_entries s JOIN tenants t ON t.id = s.tenant_id
        LEFT JOIN clients c ON s.scope = 'client' AND c.id = s.scope_id LEFT JOIN campaigns p ON s.scope = 'campaign' AND p.id = s.scope_id
      WHERE s.effective_at <= clock_timestamp() AND (s.expires_at IS NULL OR s.expires_at > clock_timestamp())
      UNION ALL
      SELECT * FROM (SELECT DISTINCT ON (r.client_id, r.e164) 'phone.sales', r.e164, 'client', c.name, 'objection', r.recorded_by, r.recorded_at,
          NULL::timestamptz, NULL::timestamptz
        FROM consent_records r JOIN clients c ON c.id = r.client_id
        WHERE r.kind = 'consent' AND r.outcome = 'refused' AND NOT EXISTS (SELECT 1 FROM consent_records g WHERE g.client_id = r.client_id AND g.e164 = r.e164
          AND g.kind = 'consent' AND g.outcome = 'given' AND g.recording_id IS NOT NULL AND g.recorded_at > r.recorded_at AND g.interaction_id <> r.interaction_id)
        ORDER BY r.client_id, r.e164, r.recorded_at DESC) said_no
    )
    SELECT r.channel, r.e164, CASE WHEN r.scope <> 'tenant' THEN r.scope WHEN (SELECT count(*) FROM tenants) = 1 THEN 'company' ELSE 'workspace' END AS scope,
      left(r.scope_name, 300) AS scope_name, r.source, left(COALESCE(NULLIF(u.name, ''), u.email), 300) AS recorded_by, r.at, r.expires_at, r.lifted_at,
      (count(*) OVER ())::int AS total
    FROM refusals r LEFT JOIN users u ON u.id = r.by_id
    ORDER BY (r.lifted_at IS NULL) DESC, r.at DESC, r.e164 LIMIT ${limit}`);
  return {
    entries: rows.map((r): Refusal => ({
      channels: [r.channel],
      address: r.e164,
      scope: { kind: r.scope as Refusal["scope"]["kind"], name: r.scope === "company" ? null : r.scope_name },
      reason: REASONS[r.source] ?? "unknown",
      from: r.source === "fennec" ? "fennec" : null,
      recordedBy: r.recorded_by,
      at: iso(r.at), expiresAt: iso(r.expires_at), liftedAt: iso(r.lifted_at),
    })),
    total: rows[0]?.total ?? 0,
    unlisted: [],
  };
}
