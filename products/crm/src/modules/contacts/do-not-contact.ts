import { sql } from "drizzle-orm";
import type { DoNotContactRead, Refusal, RefusalReason } from "@codefox/shared/contracts/do-not-contact.ts";
import { normalizePhone } from "@/common/normalize";
import type { DbOrTx } from "@/db/client";

/**
 * The Do Not Call flag and the unsubscribe on a contact (archived ones too), and the refused numbers with
 * a refusing client's name. A read: the dials and the mail queue decide from the rows themselves.
 * A marked person's mobile and direct line are listed, never their switchboard: it is many people's. A
 * person with neither, or unsubscribed with no address, is counted (`no_address`), and so is an
 * unsubscribe kept as a code after its person was deleted (`erased`). The reason comes from the audit log,
 * else it is `unknown`, never a guess.
 */

/**
 * The words the products that send Fennec a refusal use for why, and Cape's for how a number came onto its
 * list.
 */
const REASONS: Record<string, RefusalReason> = {
  unsubscribed: "asked", objection: "asked", complained: "complained", bounced: "bounced", registry: "registry", import: "import",
  vendor: "vendor", manual: "colleague", "tenant-block": "colleague",
};
/** How far an audit row's time may stand from the flag's, as `emailStopOf` allows. */
const SLACK = sql.raw("interval '1 minute'");

type Origin = { by: string | null; why: string | null; at: Date | null; recorded_by: string | null };
const NAME = sql.raw("left(COALESCE(NULLIF(u.name, ''), u.email), 300)");
const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
const entry = (e: Pick<Refusal, "channels" | "address" | "reason"> & Partial<Refusal>): Refusal =>
  ({ scope: { kind: "company", name: null }, from: null, recordedBy: null, at: null, expiresAt: null, liftedAt: null, ...e });

export async function readDoNotContact(db: DbOrTx, limit: number): Promise<DoNotContactRead> {
  // The latest audit row that touched the flag says where it came from. Lusha's enrichment writes its note
  // in the same transaction as the update, so the two rows share a time.
  const people = (await db.execute(sql`
    SELECT c.phone, c.normalized_phone, c.phone_direct, a.by, a.why, a.at, (a.vendor OR EXISTS (SELECT 1 FROM provider_call_flags f WHERE f.allowed_at IS NULL AND (f.contact_id = c.id OR f.number = c.normalized_phone))) AS vendor, ${NAME} AS recorded_by
    FROM contacts c
    LEFT JOIN LATERAL (
      SELECT e.after->>'by' AS by, e.after->>'source' AS why, e.created_at AS at, e.actor_user_id, e.after->>'doNotCall' AS set_to,
        EXISTS (SELECT 1 FROM activities v WHERE v.subject_type = 'contact' AND v.subject_id = c.id AND v.created_at = e.created_at
          AND v.payload ? 'lusha' AND v.body IS NOT NULL) AS vendor
      FROM audit_events e WHERE e.entity_type = 'contact' AND e.entity_id = c.id AND e.after ? 'doNotCall'
      ORDER BY e.created_at DESC, e.id DESC LIMIT 1
    ) a ON a.set_to = 'true'
    LEFT JOIN users u ON u.id = a.actor_user_id
    WHERE c.do_not_call`)) as unknown as Array<Origin & { phone: string | null; normalized_phone: string | null; phone_direct: string | null; vendor: boolean | null }>;

  // The person's own use of Fennec's link outranks a product's ask; else the first ask is what set the flag.
  const unsubscribed = (await db.execute(sql`
    SELECT c.normalized_email AS email, c.email_unsubscribed_at AS at, a.by, a.why
    FROM contacts c
    LEFT JOIN LATERAL (
      SELECT CASE WHEN e.action = 'contact.unsubscribed' THEN NULL ELSE e.after->>'by' END AS by,
        CASE WHEN e.action = 'contact.unsubscribed' THEN 'unsubscribed' ELSE e.after->>'reason' END AS why
      FROM audit_events e WHERE e.entity_type = 'contact' AND e.entity_id = c.id AND e.action LIKE 'contact.unsubscribed%'
        AND e.created_at >= c.email_unsubscribed_at - ${SLACK}
      ORDER BY (e.action = 'contact.unsubscribed') DESC, e.created_at, e.id LIMIT 1
    ) a ON true
    WHERE c.email_unsubscribed_at IS NOT NULL`)) as unknown as Array<Omit<Origin, "recorded_by"> & { email: string | null }>;

  const numbers = (await db.execute(sql`
    SELECT n.e164, n.source AS by, n.blocked_at AS at, n.lifted_at,
      CASE WHEN n.source = 'fennec' AND EXISTS (SELECT 1 FROM provider_call_flags f WHERE f.number = n.e164) THEN 'vendor' ELSE a.why END AS why
    FROM do_not_call_numbers n
    LEFT JOIN LATERAL (
      SELECT e.after->>'source' AS why FROM audit_events e
      WHERE e.entity_type = 'phone_number' AND e.entity_id = n.source_ref AND e.action = 'phone_number.do_not_call' ORDER BY e.created_at DESC LIMIT 1
    ) a ON true`)) as unknown as Array<Omit<Origin, "recorded_by"> & { e164: string; lifted_at: Date | null }>;

  const flags = (await db.execute(sql`SELECT number, flagged_at AS at, allowed_at FROM provider_call_flags WHERE number LIKE '+%'`)) as unknown as Array<{ number: string; at: Date; allowed_at: Date | null }>;
  const forClients = (await db.execute(sql`
    SELECT r.client_id, r.client_name, r.e164, r.refused_at AS at, r.lifted_at, c.phone, c.phone_direct
    FROM client_refusals r LEFT JOIN contacts c ON c.id = r.contact_id
    ORDER BY (r.lifted_at IS NULL) DESC, r.refused_at DESC`)) as unknown as Array<{ client_id: string; client_name: string; e164: string | null; at: Date; lifted_at: Date | null; phone: string | null; phone_direct: string | null }>;

  // Kept as codes, so there is no address to list.
  const [{ deleted }] = (await db.execute(sql`SELECT count(*)::int AS deleted FROM kept_unsubscribes`)) as unknown as [{ deleted: number }];

  let noAddress = 0;
  const entries: Refusal[] = numbers.map((n) =>
    entry({ channels: ["phone"], address: n.e164, reason: REASONS[n.why ?? ""] ?? "unknown", from: n.by === "fennec" ? null : n.by, at: iso(n.at), liftedAt: iso(n.lifted_at) }));
  for (const p of people) {
    const own = new Set([p.normalized_phone ?? normalizePhone(p.phone), normalizePhone(p.phone_direct)].filter((n) => n !== null));
    if (!own.size) noAddress++;
    const reason = p.vendor ? "vendor" : (REASONS[p.why ?? ""] ?? (p.recorded_by ? "colleague" : "unknown"));
    for (const address of own) entries.push(entry({ channels: ["phone"], address, reason, from: p.by, recordedBy: p.vendor ? null : p.recorded_by, at: iso(p.at) }));
  }
  // A provider's flag nobody here is marked for (their number was changed, or they are gone), or one a
  // manager allowed.
  const listed = new Set(entries.filter((e) => e.liftedAt === null).map((e) => e.address));
  for (const f of flags) {
    if (f.allowed_at || !listed.has(f.number)) entries.push(entry({ channels: ["phone"], address: f.number, reason: "vendor", at: iso(f.at), liftedAt: iso(f.allowed_at) }));
  }
  // One no is kept about the number and about each person whose number it is: told once an address and
  // client, in force first.
  const told = new Set<string>();
  for (const r of forClients) {
    for (const address of new Set([r.e164 ?? normalizePhone(r.phone), normalizePhone(r.phone_direct)].filter((n) => n !== null))) {
      const key = `${address} ${r.client_id}`;
      if (told.has(key)) continue;
      told.add(key);
      entries.push(entry({ channels: ["phone"], address, scope: { kind: "client", name: r.client_name }, reason: "asked", from: "cape", at: iso(r.at), liftedAt: iso(r.lifted_at) }));
    }
  }
  for (const m of unsubscribed) {
    if (!m.email) noAddress++;
    else entries.push(entry({ channels: ["email.marketing", "email.direct"], address: m.email, reason: REASONS[m.why ?? ""] ?? "unknown", from: m.by, at: iso(m.at) }));
  }
  // Those in force first, then the newest; one with no date is as old as can be.
  entries.sort((a, b) => Number(a.liftedAt !== null) - Number(b.liftedAt !== null) || (b.at ?? "").localeCompare(a.at ?? ""));
  return { entries: entries.slice(0, limit), total: entries.length, unlisted: [...(noAddress ? [{ kind: "no_address" as const, count: noAddress }] : []), ...(deleted ? [{ kind: "erased" as const, count: deleted }] : [])] };
}
