import {
  CONTACT_LOOKUP_MAX_MATCHES,
  type ContactMatch,
} from "@codefox/shared/contracts/contact-lookup.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
import { contactByNumber } from "@codefox/shared/suite/fennec-messages.ts";
import { sql } from "drizzle-orm";
import { logAccess } from "@/lib/admin/access-log";
import { numberKey } from "@/lib/calls/number-key";
import { env, type Env } from "@/lib/config/env";
import { db, type DbOrTx } from "@/lib/db/client";
import { newId } from "@/lib/ids";
import type { FennecContact } from "@/lib/db/schema/fennec";
import { normaliseDialled } from "@/lib/outbound/number";
import { DEFAULT_RETENTION_DAYS } from "@/lib/admin/recording-policy";
import { fennecRecordUrl } from "./contact-view";
import { fennecPeer } from "./settings";
import { askGrowthBeforeDial } from "@/lib/integrations/growth/call-list";
import { CUSTOMERS, PHONE } from "@/lib/place-names";

/**
 * Plan 06 P3 (stage 9): who Fennec has on a number — asked by Cape's server, never the browser (the pair secret never
 * leaves it). A read that returns personal data, so the request is timestamped and signed over `${ts}.${body}`
 * (`@codefox/shared/contracts/contact-lookup.ts`, 300 s skew). It never slows a call: 800 ms at most, and a timeout,
 * a refusal or a Fennec that is down all mean "unknown" — the offer goes ahead with the number alone.
 */
const LOOKUP_BUDGET_MS = 800;
/** A number no person has (NANP's 555-01xx fiction block): what Test connection asks about. */
const TEST_NUMBER = "+15555550100";

/** `doNotCall`: Fennec's answer for the number, for everybody. `refusedClients`: the clients it is refused for alone. `allowed`: somebody there holds it and nobody holding it is marked, for certain. */
type LookupResult = { ok: true; matches: ContactMatch[]; doNotCall: boolean; refusedClients: string[]; allowed: boolean } | { ok: false; code: string };
type Fetch = typeof fetch;

async function askFennec(e164: string, opts: { env?: Env; fetchImpl?: Fetch; timeoutMs?: number } = {}): Promise<LookupResult> {
  const peer = fennecPeer(opts.env ?? env());
  if (!peer) return { ok: false, code: "not_configured" };
  const r = await askPeer(contactByNumber, { e164 }, { from: "cape", to: "fennec", peer,
    timeoutMs: opts.timeoutMs ?? LOOKUP_BUDGET_MS, fetchImpl: opts.fetchImpl });
  if (!r.ok) return { ok: false, code: r.why === "status" ? String(r.status) : r.why === "unreadable" ? "bad_response" : r.why };
  // A link is drawn on Cape's screens: only ever one on Fennec's own origin, whatever the answer said.
  // With the record Fennec named, the link opens it (the lead or the opportunity), built here.
  const { matches } = r.data;
  const doNotCall = r.data.doNotCall === true || matches.some(m => m.doNotCall);
  // Nobody on the number is not "allowed": a person deleted, or whose number was edited, never said yes. Nor are five
  // people from a Fennec that sends no answer for the number itself: a sixth may be marked.
  const allowed = !doNotCall && matches.length > 0 && (r.data.doNotCall === false || matches.length < CONTACT_LOOKUP_MAX_MATCHES);
  return { ok: true, doNotCall, refusedClients: r.data.refusedClients ?? [], allowed, matches: matches.map(m => ({ ...m,
    url: !m.record && sameOrigin(m.url, peer.origin) ? m.url : fennecRecordUrl(peer.origin, m) })) };
}

function sameOrigin(url: string, origin: string): boolean {
  try { return new URL(url).origin === new URL(origin).origin; } catch { return false; }
}

/** Settings → Recording and AI's Test connection: the signed lookup of a number nobody has, said in words an admin can act on. */
export async function testConnection(opts: { env?: Env; fetchImpl?: Fetch } = {}): Promise<{ ok: boolean; detail: string }> {
  const peer = fennecPeer(opts.env ?? env());
  if (!peer) return { ok: false, detail: `This server has no CAPE_FENNEC_SECRET, or no ${CUSTOMERS} address.` };
  const r = await askFennec(TEST_NUMBER, { ...opts, timeoutMs: 5000 });
  if (r.ok) return { ok: true, detail: `${CUSTOMERS} answered and accepted the signature.` };
  switch (r.code) {
    case "401": return { ok: false, detail: `${CUSTOMERS} refused the signature: the two CAPE_FENNEC_SECRET values differ.` };
    case "503": return { ok: false, detail: `${CUSTOMERS} has no CAPE_FENNEC_SECRET set.` };
    case "404": return { ok: false, detail: `${CUSTOMERS} has no ${PHONE} link at this address. Is it up to date?` };
    case "timeout": return { ok: false, detail: `${CUSTOMERS} didn't answer within 5 seconds.` };
    case "network": return { ok: false, detail: `Couldn't reach ${CUSTOMERS} at ${peer.origin}.` };
    case "bad_response": return { ok: false, detail: `${CUSTOMERS} answered with something ${PHONE} doesn't understand. Is it up to date?` };
    default: return { ok: false, detail: `${CUSTOMERS} answered ${r.code}.` };
  }
}

/** A cached answer is fresh this long for naming a caller; past it the next ring asks again. A dial never relies on it:
 * it asks every time (`askBeforeDial`, review F4 C1). */
const MATCHES_FRESH_MS = 24 * 3600_000;
/** A Fennec that did not answer is not asked again for the same number sooner than this. */
const RETRY_AFTER_MS = 60_000;

/**
 * What Fennec has on this client's number: the cache when fresh, else one signed ask (800 ms) whose answer is kept —
 * and a contact Fennec marks do-not-call, or holds as refused for this client, becomes this client's do-not-call entry (`source='fennec'`, D24), so the
 * lawful-call admission refuses the number at the decision and at the fence like any other. Once nobody there is marked
 * any more, that entry ends (`endImported`); Cape's own never do. Never throws: no answer is
 * the last answer kept (or none), and a call goes ahead without a name. Each ask is in the access log as
 * `fennec.lookup`, by the number's key — never the number.
 */
export async function matchesFor(scope: { tenantId: string; clientId: string; e164: string },
  opts: { env?: Env; fetchImpl?: Fetch; force?: boolean; maxAgeMs?: number } = {}): Promise<FennecContact[] | null> {
  const e = opts.env ?? env();
  if (!fennecPeer(e)) return null;
  const [cached] = await db.execute<{ matches: FennecContact[]; answered: string | null; fresh: boolean; recent: boolean }>(sql`SELECT matches, fetched_at::text AS answered,
    (fetched_at > clock_timestamp() - ${opts.maxAgeMs ?? MATCHES_FRESH_MS} * interval '1 millisecond') AS fresh,
    (checked_at > clock_timestamp() - ${RETRY_AFTER_MS} * interval '1 millisecond') AS recent
    FROM contact_matches WHERE client_id = ${scope.clientId} AND e164 = ${scope.e164}`);
  if (cached && (cached.fresh || (cached.recent && !opts.force))) return cached.matches;
  const answer = await askFennec(scope.e164, { env: e, fetchImpl: opts.fetchImpl });
  await db.transaction(async tx => {
    if (answer.ok) {
      // One answer about a number at a time, so an entry is never ended on an answer older than the one that made it.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`suppression:${scope.tenantId}:${scope.e164}`}))`);
      const [latest] = await tx.execute<{ answered: string | null }>(sql`SELECT fetched_at::text AS answered FROM contact_matches
        WHERE client_id = ${scope.clientId} AND e164 = ${scope.e164}`);
      const overtaken = (latest?.answered ?? null) !== (cached?.answered ?? null);
      const matches: FennecContact[] = answer.matches.map(m => ({ contactId: m.contactId, name: m.name, company: m.company, companyId: m.companyId ?? null, url: m.url, ownerEmail: m.ownerEmail,
        doNotCall: m.doNotCall, record: m.record ?? null }));
      await tx.execute(sql`INSERT INTO contact_matches (tenant_id, client_id, e164, matches, fetched_at, checked_at)
        VALUES (${scope.tenantId}, ${scope.clientId}, ${scope.e164}, ${JSON.stringify(matches)}::jsonb, clock_timestamp(), clock_timestamp())
        ON CONFLICT (client_id, e164) DO UPDATE SET matches = EXCLUDED.matches, fetched_at = EXCLUDED.fetched_at, checked_at = EXCLUDED.checked_at`);
      if (answer.doNotCall || answer.refusedClients.includes(scope.clientId)) await importDoNotCall(tx, scope);
      else if (answer.allowed && !overtaken) await endImported(tx, scope);
    } else {
      await tx.execute(sql`INSERT INTO contact_matches (tenant_id, client_id, e164, checked_at) VALUES (${scope.tenantId}, ${scope.clientId}, ${scope.e164}, clock_timestamp())
        ON CONFLICT (client_id, e164) DO UPDATE SET checked_at = EXCLUDED.checked_at`);
    }
    await logAccess(tx, { userId: null, app: "fennec", action: "fennec.lookup",
      subject: `number:${numberKey(e.APP_SECRET, scope.tenantId, scope.e164).toString("hex").slice(0, 32)}`,
      detail: { clientId: scope.clientId, outcome: answer.ok ? `matches:${answer.matches.length}` : answer.code } });
  });
  return answer.ok ? answer.matches.map(m => ({ ...m })) : cached?.matches ?? null;
}

/**
 * D24: Fennec's do-not-call, as this client's entry, once. One an admin removed in Cape is not re-added (their decision);
 * one Fennec itself ended is, when Fennec marks the number again. The caller holds the number's lock.
 */
async function importDoNotCall(tx: DbOrTx, scope: { tenantId: string; clientId: string; e164: string }): Promise<void> {
  const [existing] = await tx.execute(sql`SELECT 1 FROM suppression_entries WHERE tenant_id = ${scope.tenantId} AND e164 = ${scope.e164}
    AND ((removed_at IS NULL AND (expires_at IS NULL OR expires_at > clock_timestamp())
      AND (scope = 'tenant' OR (scope = 'client' AND scope_id = ${scope.clientId}))) OR (source = 'fennec' AND scope_id = ${scope.clientId} AND removed_by IS NOT NULL)) LIMIT 1`);
  if (existing) return;
  await tx.execute(sql`INSERT INTO suppression_entries (id, tenant_id, scope, scope_id, e164, source, reason)
    VALUES (${newId("sup")}, ${scope.tenantId}, 'client', ${scope.clientId}, ${scope.e164}, 'fennec', ${`Marked do not call in ${CUSTOMERS}`})`);
}

/**
 * Fennec allows the number again: the entry that came from it, for this client, ends. Kept when somebody also objected on
 * a call while it was in force: before 0111 that objection was not written beside Fennec's entry (the call's log says
 * `already`), so this entry is the only record of it, and an admin decides. The caller holds the number's lock.
 */
async function endImported(tx: DbOrTx, scope: { tenantId: string; clientId: string; e164: string }): Promise<void> {
  const ended = await tx.execute<{ id: string }>(sql`UPDATE suppression_entries s SET removed_at = clock_timestamp(), removed_app = 'fennec'
    WHERE s.tenant_id = ${scope.tenantId} AND s.e164 = ${scope.e164} AND s.source = 'fennec' AND s.scope = 'client' AND s.scope_id = ${scope.clientId}
      AND s.removed_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM call_events v WHERE v.type = 'suppression.added' AND v.client_id = s.scope_id AND v.payload->>'already' = 'true'
        AND v.recorded_at > s.effective_at AND (EXISTS (SELECT 1 FROM caller_numbers cn WHERE cn.interaction_id = v.interaction_id AND cn.e164 = s.e164)
          OR EXISTS (SELECT 1 FROM outbound_attempts a WHERE a.interaction_id = v.interaction_id AND a.to_e164 = s.e164)
          OR EXISTS (SELECT 1 FROM outbound_attempts a JOIN lead_numbers n ON n.lead_id = a.source_ref AND a.source = 'list'
            WHERE a.interaction_id = v.interaction_id AND n.e164 = s.e164)))
    RETURNING s.id`);
  for (const { id } of ended) await logAccess(tx, { userId: null, app: "fennec", action: "fennec.do_not_call_ended", subject: `suppression:${id}` });
}

type Opts = { env?: Env; fetchImpl?: Fetch };
type DialScope = { tenantId: string; clientId: string; e164: string };

/**
 * Review F4 C1 (D24 for every dial): just before a dial is decided, Fennec is asked about each number for each client
 * whose link is on — every time, never from the cache — so a do-not-call Fennec holds now is this client's entry when the
 * admission reads it. The admission refuses a linked client's dial with no answer from the last
 * `FENNEC_ANSWER_FRESH_SECONDS` (`fennec_unchecked`): a Fennec that does not answer stops the dial. The asks run side by
 * side, each within the 800 ms budget; nothing is asked without the link.
 */
async function askBeforeDial(scopes: DialScope[], opts: Opts = {}): Promise<void> {
  if (!fennecPeer(opts.env ?? env()) || !scopes.length) return;
  const linked = new Set((await db.execute<{ client_id: string }>(sql`SELECT client_id FROM fennec_links WHERE enabled
    AND client_id = ANY(${`{${[...new Set(scopes.map(s => s.clientId))].join(",")}}`}::text[])`)).map(r => r.client_id));
  const asks = new Map(scopes.filter(s => linked.has(s.clientId)).map(s => [`${s.clientId}:${s.e164}`, s]));
  await Promise.all([...asks.values()].map(s => matchesFor(s, { ...opts, force: true, maxAgeMs: 0 }).catch(() => null)));
}

/**
 * The dial pad and "Call with Cape": the number typed, for each linked client of her tenant (the decision picks the line,
 * so the client is not known yet). A number that is not a number is the decision's to refuse.
 */
export async function beforeDial(userId: string, typed: string, opts: Opts = {}): Promise<void> {
  if (!fennecPeer(opts.env ?? env())) return;
  const links = await db.execute<{ tenant_id: string; client_id: string; home: string | null }>(sql`SELECT f.tenant_id, f.client_id,
      (SELECT o.home_country FROM outbound_settings o WHERE o.tenant_id = f.tenant_id) AS home FROM fennec_links f
    JOIN agent_sessions s ON s.tenant_id = f.tenant_id AND s.user_id = ${userId} AND s.state = 'active' WHERE f.enabled`);
  // 0100: the number as the dial reads it, in its tenant's home country (no settings row: ZA, `DEFAULT_CALLING`).
  const asks = links.flatMap(l => { const n = normaliseDialled(typed, l.home ?? "ZA"); return n.ok ? [{ tenantId: l.tenant_id, clientId: l.client_id, e164: n.e164 }] : []; });
  await askBeforeDial(asks, opts);
}

/** A lead's Call (or a power step's lead): the number chosen, or every active number of the lead. */
export async function beforeLeadDial(leadId: string, numberId: string | null, opts: Opts = {}): Promise<void> {
  // A row Growth's outreach fed: Growth's answer on the person, asked here too (admission's rule 5 reads both).
  await askGrowthBeforeDial(leadId, opts.env ?? env());
  if (!fennecPeer(opts.env ?? env())) return;
  const rows = await db.execute<{ tenant_id: string; client_id: string; e164: string }>(sql`SELECT l.tenant_id, l.client_id, n.e164
    FROM leads l JOIN lead_numbers n ON n.lead_id = l.id WHERE l.id = ${leadId} AND n.active${numberId ? sql` AND n.id = ${numberId}` : sql``}`);
  await askBeforeDial(rows.map(r => ({ tenantId: r.tenant_id, clientId: r.client_id, e164: r.e164 })), opts);
}

/** A booked callback's Call now: its number, for its client. */
export async function beforeCallbackDial(callbackId: string, opts: Opts = {}): Promise<void> {
  if (!fennecPeer(opts.env ?? env())) return;
  const rows = await db.execute<{ tenant_id: string; client_id: string; e164: string }>(sql`SELECT tenant_id, client_id, e164 FROM callbacks
    WHERE id = ${callbackId}`);
  await askBeforeDial(rows.map(r => ({ tenantId: r.tenant_id, clientId: r.client_id, e164: r.e164 })), opts);
}

/** A worklist item's Call back: its caller's presented number, for its client. */
export async function beforeWorklistDial(itemId: string, opts: Opts = {}): Promise<void> {
  if (!fennecPeer(opts.env ?? env())) return;
  const rows = await db.execute<{ tenant_id: string; client_id: string; e164: string }>(sql`SELECT w.tenant_id, w.client_id, cn.e164
    FROM worklist_items w JOIN caller_numbers cn ON cn.interaction_id = w.interaction_id AND cn.number_class = 'presented' AND cn.e164 IS NOT NULL
    WHERE w.id = ${itemId}`);
  await askBeforeDial(rows.map(r => ({ tenantId: r.tenant_id, clientId: r.client_id, e164: r.e164 })), opts);
}

/**
 * Beside the tick: every caller ringing now on a linked client's line, asked about once, so the ringing card can say who
 * it is. Never in the offer's path — the card shows the number until the answer lands (a second or so).
 */
export async function lookUpRingingCallers(opts: { env?: Env; fetchImpl?: Fetch; limit?: number } = {}): Promise<number> {
  const e = opts.env ?? env();
  if (!fennecPeer(e)) return 0;
  const rows = await db.execute<{ tenant_id: string; client_id: string; e164: string }>(sql`
    SELECT DISTINCT i.tenant_id, i.client_id, cn.e164 FROM interactions i
    JOIN fennec_links f ON f.client_id = i.client_id AND f.enabled
    JOIN caller_numbers cn ON cn.interaction_id = i.id AND cn.number_class = 'presented' AND cn.e164 IS NOT NULL
    LEFT JOIN contact_matches m ON m.client_id = i.client_id AND m.e164 = cn.e164
    WHERE i.state = 'live' AND i.direction = 'inbound' AND i.started_at > clock_timestamp() - interval '15 minutes'
      AND (m.e164 IS NULL OR (m.fetched_at IS NULL OR m.fetched_at <= clock_timestamp() - ${MATCHES_FRESH_MS} * interval '1 millisecond')
        AND m.checked_at <= clock_timestamp() - ${RETRY_AFTER_MS} * interval '1 millisecond')
    LIMIT ${opts.limit ?? 10}`);
  await Promise.all(rows.map(r => matchesFor({ tenantId: r.tenant_id, clientId: r.client_id, e164: r.e164 }, opts).catch(() => null)));
  return rows.length;
}

/** Hourly: names go with the calls — a number none of the client's calls still keeps inside the recording retention. */
export async function pruneMatches(): Promise<number> {
  const gone = await db.execute(sql`DELETE FROM contact_matches m WHERE NOT EXISTS (SELECT 1 FROM caller_numbers cn
      JOIN interactions i ON i.id = cn.interaction_id
      LEFT JOIN recording_policies p ON p.tenant_id = i.tenant_id
    WHERE cn.client_id = m.client_id AND cn.e164 = m.e164
      AND i.started_at > clock_timestamp() - COALESCE(p.retention_days, ${DEFAULT_RETENTION_DAYS}) * interval '1 day')
    AND m.checked_at < clock_timestamp() - interval '1 day' RETURNING m.e164`);
  return gone.length;
}

/** The contact Cape may name on a call: one match only — two people on one number is never a guess (R2). */
export function soleContact(matches: FennecContact[] | null | undefined): FennecContact | null {
  return matches?.length === 1 ? matches[0] : null;
}
