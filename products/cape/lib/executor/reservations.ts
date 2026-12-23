import { sql } from "drizzle-orm";
import { db, type DbOrTx, type Tx } from "@/lib/db/client";
import type { ReservationRef } from "@/lib/db/schema/executor";
import { env } from "@/lib/config/env";
import { providerTelnyx } from "@/lib/config/provider";
import { driverConfig } from "@/lib/driver/config";
import { readProfileBounds, type OutboundProfileBounds } from "@/lib/outbound/provider-profile";
import { decide } from "@/lib/engine/decide";
import type { EngineLease } from "@/lib/engine/lease";
import { tickItem } from "@/lib/engine/tick-item";
import { newId } from "@/lib/ids";
import { terminationRateOf, type LegBill, type Quote } from "@/lib/outbound/billing";
import { DEFAULT_OUTBOUND_LIMITS, ORIGINATION_FLOOR, originationsCap, readLimits } from "@/lib/outbound/limits";

/**
 * A Twilio bill (`covers`) is each Call's price, so the quote's charges no Call covers (conference seats, the
 * recording) are added at their quoted rate. `rated`: some price is not posted yet, so every charge is taken that
 * way.
 */
function billTotal(bills: LegBill[], quote: Quote): { usd: number; rated: boolean; declared: number } {
  const minutes = Math.ceil(Math.max(0, ...bills.map(b => b.seconds ?? 0)) / 60);
  const at = (lines: Quote["lines"]) => lines.reduce((s, l) => s + l.usdPerMin * l.count * minutes, 0);
  const round = (n: number) => Math.round(n * 1e6) / 1e6;
  if (bills.some(b => b.pricePending)) return { usd: round(at(quote.lines ?? [])), rated: true, declared: 0 };
  const covered = new Set(bills.flatMap(b => b.covers ?? []));
  const declared = covered.size ? round(at((quote.lines ?? []).filter(l => !covered.has(l.charge)))) : 0;
  return { usd: round(bills.reduce((s, b) => s + b.usd, 0) + declared), rated: false, declared };
}

/**
 * Scope rows are taken under lock in canonical order. A reservation is converted in the transaction that marks the
 * command `submitted`, and released only on proof that nothing executed: a timeout, a 5xx or the passage of time
 * keeps it committed. Expiry alerts, never frees.
 */

type ReservationClass = "leg-concurrency" | "spend" | "cps-token";
type SubjectClass = "outbound-customer" | "external-transfer";

/** What a new client row starts at. A save in Settings → Calling writes the row. */
export const CLIENT_DAILY_BUDGET_USD = DEFAULT_OUTBOUND_LIMITS.budgetUsdPerDay;
/**
 * Twice a client's default budget, so on a one-client install the client's own binds first. On Telnyx it is the
 * outbound profile's own daily limit instead: Telnyx stops new calls there whatever Cape's cap says.
 */
const PROVIDER_DAILY_LIMIT_USD = 100;
export const providerDailyLimitUsd = (driver: string, profile: OutboundProfileBounds): number => driver === "telnyx" ? profile.dailySpendLimitUsd : PROVIDER_DAILY_LIMIT_USD;
export const PROVIDER_CAP_RANGE = { min: 1, max: 100_000 } as const;
/** The floor of `originationsCap`. */
const CLIENT_CONCURRENT_LEGS = ORIGINATION_FLOOR;
/**
 * Telnyx enforces the outbound profile's `concurrent_call_limit` itself. Twilio has no such limit, so the profile
 * scope is tracked, not capped.
 */
const profileConcurrentLegs = (driver: string, profile: OutboundProfileBounds): number | null => driver === "telnyx" ? profile.concurrentCalls : null;
/**
 * Telnyx states no per-profile limit for TeXML, and a Twilio account's outbound CPS is 1 unless Twilio raises it. A
 * full window is never a failure: the call goes out on the next tick.
 */
const PROFILE_CPS = 1;
/** The fence's refusal when the profile's CPS window is full: not sent this tick, sent on the next (not a failure). */
export const CPS_WAIT = "cps_window_full";
/** A spend reservation is settled from the bill once its legs have been over this long (records post minutes late). */
const BILL_LAG_SECONDS = 5 * 60;
/** No bill a day after the legs ended: settled at its maximum, as if we paid. */
const BILL_GIVE_UP_SECONDS = 24 * 3600;

const RANK: Record<string, number> = { tenant: 0, client: 1, campaign: 2, account: 3, profile: 4 };
const rankOf = (key: string) => RANK[key.split(":")[0]] ?? 9;
/** The canonical lock order. */
const canonicalScopes = (keys: string[]) => [...new Set(keys)].sort((a, b) => rankOf(a) - rankOf(b) || (a < b ? -1 : a > b ? 1 : 0));

const textArray = (items: string[]) => sql`ARRAY[${sql.join(items.map(i => sql`${i}`), sql`, `)}]::text[]`;
const safe = (s: string) => s.replace(/[^A-Za-z0-9_:+.-]/g, "_").slice(0, 120);
export function providerScopes(): { account: string; profile: string } {
  const driver = driverConfig().id;
  const account = driver === "telnyx" ? providerTelnyx().accountSid : env().TWILIO_ACCOUNT_SID ?? null;
  const id = safe(`${driver}:${account ?? "unbound"}`);
  return { account: `account:${id}`, profile: `profile:${id}:outbound` };
}

function scopeKeys(cls: ReservationClass, s: { tenantId: string; clientId: string; campaignId?: string | null }): string[] {
  const p = providerScopes();
  const own = [`tenant:${safe(s.tenantId)}`, `client:${safe(s.clientId)}`, ...(s.campaignId ? [`campaign:${safe(s.campaignId)}`] : [])];
  if (cls === "cps-token") return canonicalScopes([p.account, p.profile]);
  if (cls === "spend") return canonicalScopes([...own, p.account]);
  return canonicalScopes([...own, p.account, p.profile]);
}

/** Null: tracked, not capped. */
function defaultCap(cls: ReservationClass, key: string, profile: OutboundProfileBounds): number | null {
  const kind = key.split(":")[0];
  if (cls === "leg-concurrency") return kind === "client" ? CLIENT_CONCURRENT_LEGS : kind === "profile" ? profileConcurrentLegs(key.split(":")[1], profile) : null;
  if (cls === "spend") return kind === "client" ? CLIENT_DAILY_BUDGET_USD : kind === "account" ? providerDailyLimitUsd(key.split(":")[1], profile) : null;
  return kind === "profile" ? PROFILE_CPS : null;
}

const windowSql = (cls: ReservationClass) => cls === "spend" ? sql`date_trunc('day', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`
  : cls === "cps-token" ? sql`date_trunc('second', clock_timestamp())` : sql`NULL::timestamptz`;
const occupiedLegSql = (r: unknown) => sql`(CASE WHEN ${r}.subject_class = 'external-transfer' THEN ${r}.subject_ref
  ELSE (SELECT a.leg_id FROM outbound_attempts a WHERE a.id = ${r}.subject_ref) END)`;

/** Counted free at once; the settle pass records it settled. */
const legEndedSql = (r: unknown) => sql`EXISTS (SELECT 1 FROM legs l WHERE l.id = ${occupiedLegSql(r)} AND l.state = 'ended')`;
/** What a reservation counts for, in its scope and window: a leg or a token each, spend its amount (or, settled, what was billed). */
const usedSql = (cls: ReservationClass, key: string) => cls === "spend"
  ? sql`(SELECT COALESCE(sum(CASE WHEN r.state = 'settled' THEN r.settled_amount ELSE r.amount END), 0)::float8 FROM reservations r
      WHERE r.class = 'spend' AND r.scope_keys @> ${textArray([key])} AND r.state <> 'released' AND r.window_start = ${windowSql("spend")})`
  : cls === "cps-token"
    ? sql`(SELECT count(*)::float8 FROM reservations r WHERE r.class = 'cps-token' AND r.scope_keys @> ${textArray([key])} AND r.window_start = ${windowSql("cps-token")})`
    : sql`(SELECT count(*)::float8 FROM reservations r WHERE r.class = 'leg-concurrency' AND r.scope_keys @> ${textArray([key])} AND r.state IN ('held', 'committed')
        AND NOT ${legEndedSql(sql`r`)})`;

export interface Refusal { class: ReservationClass; scopeKey: string; cap: number; used: number; amount: number }

/** Locks are held to the end of the caller's transaction. */
async function lockAndCheck(tx: Tx, wants: { cls: ReservationClass; keys: string[]; amount: number; uncapped?: boolean }[],
  caps: Map<string, number | null> = new Map()): Promise<Refusal | null> {
  const k = (cls: ReservationClass, key: string) => `${cls}|${key}`;
  const profile = await readProfileBounds(tx);
  const rows = wants.flatMap(w => w.keys.map(key => ({ cls: w.cls, key, cap: caps.has(k(w.cls, key)) ? caps.get(k(w.cls, key))! : defaultCap(w.cls, key, profile) })));
  for (const r of rows) await tx.execute(sql`INSERT INTO reservation_scopes (class, scope_key, cap) VALUES (${r.cls}, ${r.key}, ${r.cap}) ON CONFLICT DO NOTHING`);
  const order = canonicalScopes(rows.map(r => r.key));
  const locked = await tx.execute<{ class: ReservationClass; scope_key: string; cap: number | null }>(sql`SELECT class, scope_key, cap::float8 AS cap
    FROM reservation_scopes WHERE (class, scope_key) IN (${sql.join(rows.map(r => sql`(${r.cls}, ${r.key})`), sql`, `)})
    ORDER BY array_position(${textArray(order)}, scope_key), class FOR UPDATE`);
  for (const key of order) for (const w of wants) {
    if (!w.keys.includes(key)) continue;
    const scope = locked.find(l => l.class === w.cls && l.scope_key === key);
    if (!scope || scope.cap === null || w.uncapped) continue;
    const [{ used }] = await tx.execute<{ used: number }>(sql`SELECT ${usedSql(w.cls, key)} AS used`);
    if (Number(used) + w.amount > Number(scope.cap) + 1e-9) return { class: w.cls, scopeKey: key, cap: Number(scope.cap), used: Number(used), amount: w.amount };
  }
  return null;
}

async function logEvents(tx: Tx, type: "held" | "committed" | "settled" | "released" | "expired",
  rows: { id: string; class: string; scope_keys: string[]; amount: string | number; command_id: string | null }[], detail: (r: { id: string }) => Record<string, unknown> = () => ({})) {
  // In class order: UPDATE ... RETURNING promises none, and Postgres 19 varies it where 17 did not.
  const ordered = [...rows].sort((a, b) => (a.class < b.class ? -1 : a.class > b.class ? 1 : 0));
  for (const r of ordered) await tx.execute(sql`INSERT INTO reservation_events (reservation_id, type, class, scope_keys, amount, command_id, detail)
    VALUES (${r.id}, ${type}, ${r.class}, ${textArray(r.scope_keys)}, ${r.amount}, ${r.command_id}, ${JSON.stringify(detail(r))}::jsonb)`);
}

export interface Subject { subjectClass: SubjectClass; subjectRef: string; tenantId: string; clientId: string; interactionId: string;
  attemptId: string | null; campaignId?: string | null; spend: Quote;
  /** The lease is twice it. */
  maxSeconds: number }

/**
 * Off, no spend cap is compared, but the rows are still taken and the spend still held and settled, so turning it
 * back on counts the whole day.
 */
export async function dailyBudgetOn(q: DbOrTx, tenantId: string): Promise<boolean> {
  const [row] = await q.execute<{ enabled: boolean }>(sql`SELECT daily_budget_enabled AS enabled FROM outbound_settings WHERE tenant_id = ${tenantId}`);
  return row ? row.enabled : true;
}

export async function headroom(tx: Tx, s: Omit<Subject, "subjectRef" | "interactionId" | "attemptId" | "maxSeconds">): Promise<Refusal | null> {
  return lockAndCheck(tx, [{ cls: "leg-concurrency", keys: scopeKeys("leg-concurrency", s), amount: 1 },
    { cls: "spend", keys: scopeKeys("spend", s), amount: s.spend.usd, uncapped: !(await dailyBudgetOn(tx, s.tenantId)) }], await clientCaps(tx, s));
}

/**
 * "Up to the agents signed in" is tracked and not capped here: the admission counts it at that moment, which no
 * stored number can.
 */
export async function clientCaps(tx: DbOrTx, s: { tenantId: string; clientId: string }): Promise<Map<string, number | null>> {
  const limits = await readLimits(tx, s.clientId);
  const client = `client:${safe(s.clientId)}`;
  return new Map([[`leg-concurrency|${client}`, limits.liveCalls === null ? null : originationsCap(limits.liveCalls)], [`spend|${client}`, limits.budgetUsdPerDay]]);
}

export async function holdReservations(tx: Tx, s: Subject): Promise<{ refs: ReservationRef[] } | { refused: Refusal }> {
  const refused = await headroom(tx, s);
  if (refused) return { refused };
  const refs: ReservationRef[] = [];
  for (const cls of ["leg-concurrency", "spend"] as const) {
    const id = newId("rsv"), keys = scopeKeys(cls, s), amount = cls === "spend" ? s.spend.usd : 1;
    const [row] = await tx.execute<{ id: string; class: string; scope_keys: string[]; amount: string; command_id: string | null }>(sql`INSERT INTO reservations
      (id, class, subject_class, subject_ref, tenant_id, client_id, interaction_id, attempt_id, scope_keys, amount, window_start, quote, expires_at)
      VALUES (${id}, ${cls}, ${s.subjectClass}, ${s.subjectRef}, ${s.tenantId}, ${s.clientId}, ${s.interactionId}, ${s.attemptId}, ${textArray(keys)}, ${amount},
        ${windowSql(cls)}, ${JSON.stringify(cls === "spend" ? s.spend : {})}::jsonb, clock_timestamp() + ${2 * s.maxSeconds} * interval '1 second')
      RETURNING id, class, scope_keys, amount::text, command_id`);
    await logEvents(tx, "held", [row], () => ({ subjectClass: s.subjectClass, subjectRef: s.subjectRef }));
    refs.push({ reservationId: id, class: cls, scopeKey: keys.join(","), amount, state: "held" });
  }
  return { refs };
}

export async function heldRefs(tx: Tx, subjectRef: string): Promise<ReservationRef[]> {
  const rows = await tx.execute<{ id: string; class: string; scope_keys: string[]; amount: number }>(sql`SELECT id, class, scope_keys, amount::float8 AS amount
    FROM reservations WHERE subject_ref = ${subjectRef} AND class <> 'cps-token' AND state = 'held' AND command_id IS NULL ORDER BY class`);
  return rows.map(r => ({ reservationId: r.id, class: r.class, scopeKey: r.scope_keys.join(","), amount: Number(r.amount), state: "held" as const }));
}
/** Bind a subject's held reservations to the command that now declares them (inserted first: the column is a foreign key). */
export async function attachCommand(tx: Tx, subjectRef: string, commandId: string): Promise<void> {
  await tx.execute(sql`UPDATE reservations SET command_id = ${commandId}
    WHERE subject_ref = ${subjectRef} AND class <> 'cps-token' AND state = 'held' AND command_id IS NULL`);
}

/**
 * Throws `quota_exhausted:<class>:<scope>` (nothing is sent; the command fails with it) or `CPS_WAIT` (nothing is
 * sent this tick).
 */
export async function convertAtSubmission(tx: Tx, command: { id: string; tenantId: string; clientId: string | null; interactionId: string | null;
  attemptId: string | null; reservationRefs: ReservationRef[] }): Promise<void> {
  for (const cls of ["leg-concurrency", "spend"] as const)
    if (!command.reservationRefs.some(r => r.class === cls)) throw new Error(`quota_exhausted:${cls}:undeclared`);
  const ids = command.reservationRefs.map(r => r.reservationId);
  const rows = await tx.execute<{ id: string; class: string; state: string; command_id: string | null; scope_keys: string[] }>(sql`SELECT id, class, state,
    command_id, scope_keys FROM reservations WHERE id IN (${sql.join(ids.map(id => sql`${id}`), sql`, `)}) ORDER BY id FOR UPDATE`);
  for (const ref of command.reservationRefs) {
    const row = rows.find(r => r.id === ref.reservationId);
    if (!row || row.class !== ref.class || row.command_id !== command.id || (row.state !== "held" && row.state !== "committed"))
      throw new Error(`quota_exhausted:${ref.class}:${row?.scope_keys.join(",") ?? ref.scopeKey}`.slice(0, 200));
  }
  // A rate token for this second, on the profile; a full window waits for the next tick.
  const s = { tenantId: command.tenantId, clientId: command.clientId ?? "" };
  const keys = scopeKeys("cps-token", s);
  if (await lockAndCheck(tx, [{ cls: "cps-token", keys, amount: 1 }])) throw new Error(CPS_WAIT);
  const [first] = await tx.execute<{ subject_class: string; subject_ref: string; tenant_id: string; client_id: string; interaction_id: string; attempt_id: string | null }>(sql`
    SELECT subject_class, subject_ref, tenant_id, client_id, interaction_id, attempt_id FROM reservations WHERE id = ${ids[0]}`);
  const [token] = await tx.execute<{ id: string; class: string; scope_keys: string[]; amount: string; command_id: string }>(sql`INSERT INTO reservations
    (id, class, subject_class, subject_ref, tenant_id, client_id, interaction_id, attempt_id, command_id, scope_keys, amount, window_start, state, committed_at)
    VALUES (${newId("rsv")}, 'cps-token', ${first.subject_class}, ${first.subject_ref}, ${first.tenant_id}, ${first.client_id}, ${first.interaction_id},
      ${first.attempt_id}, ${command.id}, ${textArray(keys)}, 1, ${windowSql("cps-token")}, 'committed', clock_timestamp())
    RETURNING id, class, scope_keys, amount::text, command_id`);
  await logEvents(tx, "committed", [token]);
  const converted = await tx.execute<{ id: string; class: string; scope_keys: string[]; amount: string; command_id: string }>(sql`UPDATE reservations
    SET state = 'committed', committed_at = clock_timestamp() WHERE id IN (${sql.join(ids.map(id => sql`${id}`), sql`, `)}) AND state = 'held'
    RETURNING id, class, scope_keys, amount::text, command_id`);
  await logEvents(tx, "committed", converted);
}

const provenNeverExecutedSql = sql`(
  -- An outbound attempt that ended never-executed before any customer was committed: nothing was ever sent.
  (r.command_id IS NULL AND EXISTS (SELECT 1 FROM outbound_attempts a WHERE a.id = r.attempt_id AND a.placement = 'never-executed' AND a.ended_at IS NOT NULL))
  -- ES-4: the command failed or was cancelled, and every submission it ever had is never-executed (or it had none).
  OR EXISTS (SELECT 1 FROM commands c WHERE c.id = r.command_id AND c.state IN ('failed', 'cancelled')
    AND NOT EXISTS (SELECT 1 FROM command_submissions s WHERE s.command_id = c.id AND s.knowledge_state <> 'never-executed')))`;

/** Release what is provably never executed. Never anything weaker. */
export async function releaseByProof(tx: Tx, which: { commandId: string } | { subjectRef: string } | { all: true }, reason: string): Promise<number> {
  const filter = "commandId" in which ? sql`r.command_id = ${which.commandId}` : "subjectRef" in which ? sql`r.subject_ref = ${which.subjectRef}` : sql`TRUE`;
  const rows = await tx.execute<{ id: string; class: string; scope_keys: string[]; amount: string; command_id: string | null }>(sql`UPDATE reservations r
    SET state = 'released', released_at = clock_timestamp(), released_reason = ${reason.slice(0, 200)}
    WHERE ${filter} AND r.class <> 'cps-token' AND r.state IN ('held', 'committed') AND ${provenNeverExecutedSql}
    RETURNING r.id, r.class, r.scope_keys, r.amount::text, r.command_id`);
  await logEvents(tx, "released", rows, () => ({ reason }));
  return rows.length;
}

const coveredLegsSql = (r: unknown) => sql`(SELECT array_agg(l.id) FROM legs l WHERE (l.id = ${r}.subject_ref AND ${r}.subject_class = 'external-transfer')
  OR (${r}.subject_class = 'outbound-customer' AND l.interaction_id = ${r}.interaction_id AND (l.role = 'agent' OR l.attempt_id = ${r}.subject_ref)))`;
export interface SettleReads {
  bill?: (callControlId: string) => Promise<LegBill>;
}
export interface SettleReport { released: number; legsSettled: number; tokensSettled: number; billed: number; atMaximum: number; expired: number; rates: number;
  /** Settled at the declared rate × billed minutes (a price still to come), and settled again from a price that came. */
  rated: number; trueUps: number }

export async function settleReservations(owner: EngineLease, reads: SettleReads, opts: { stopped?: () => boolean; bills?: number } = {}): Promise<SettleReport> {
  const report: SettleReport = { released: 0, legsSettled: 0, tokensSettled: 0, billed: 0, atMaximum: 0, expired: 0, rates: 0, rated: 0, trueUps: 0 };
  // Any proof that arrived without a release beside it (a deadline cancelled a command, a crash between the two).
  // Each step decides only when there is something to record (a decision is a row: an idle pass writes none).
  const [todo] = await db.execute<{ release: boolean; legs: boolean; tokens: boolean }>(sql`SELECT
    EXISTS (SELECT 1 FROM reservations r WHERE r.class <> 'cps-token' AND r.state IN ('held', 'committed') AND ${provenNeverExecutedSql}) AS release,
    EXISTS (SELECT 1 FROM reservations r WHERE r.class = 'leg-concurrency' AND r.state = 'committed' AND ${legEndedSql(sql`r`)}) AS legs,
    EXISTS (SELECT 1 FROM reservations WHERE class = 'cps-token' AND state = 'committed' AND window_start < date_trunc('second', clock_timestamp())) AS tokens`);
  if (todo.release) report.released = await decide(owner, d => releaseByProof(d.tx, { all: true }, "never-executed"));
  // A leg slot settles only on the leg's end.
  if (todo.legs) report.legsSettled = await decide(owner, async d => {
    const rows = await d.tx.execute<{ id: string; class: string; scope_keys: string[]; amount: string; command_id: string | null }>(sql`UPDATE reservations r
      SET state = 'settled', settled_at = clock_timestamp(), settle_source = 'leg-ended'
      WHERE r.class = 'leg-concurrency' AND r.state = 'committed' AND ${legEndedSql(sql`r`)}
      RETURNING r.id, r.class, r.scope_keys, r.amount::text, r.command_id`);
    await logEvents(d.tx, "settled", rows, () => ({ source: "leg-ended" }));
    return rows.length;
  });
  if (todo.tokens) report.tokensSettled = await decide(owner, async d => {
    const rows = await d.tx.execute<{ id: string; class: string; scope_keys: string[]; amount: string; command_id: string | null }>(sql`UPDATE reservations
      SET state = 'settled', settled_at = clock_timestamp(), settle_source = 'window'
      WHERE class = 'cps-token' AND state = 'committed' AND window_start < date_trunc('second', clock_timestamp())
      RETURNING id, class, scope_keys, amount::text, command_id`);
    await logEvents(d.tx, "settled", rows, () => ({ source: "window" }));
    return rows.length;
  });
  // Spend, from the bill: committed, its command not left unknown, and the call over a while ago: the external leg
  // ended; for an outbound call its customer leg ended and the call closed (on Telnyx the room's end is often the only
  // end an agent's leg ever reports).
  const due = await db.execute<{ id: string; legs: string[] | null; ended_seconds: number | null; quote: Quote }>(sql`SELECT r.id, ${coveredLegsSql(sql`r`)} AS legs,
      EXTRACT(EPOCH FROM clock_timestamp() - GREATEST(l.ended_at, i.closed_at, r.committed_at))::float8 AS ended_seconds, r.quote
    FROM reservations r JOIN commands c ON c.id = r.command_id JOIN interactions i ON i.id = r.interaction_id
      JOIN legs l ON l.id = ${occupiedLegSql(sql`r`)}
    WHERE r.class = 'spend' AND r.state = 'committed' AND c.state NOT IN ('uncertain', 'unresolved', 'submitted') AND l.state = 'ended'
      AND (r.subject_class = 'external-transfer' OR i.state = 'closed')
      AND GREATEST(l.ended_at, i.closed_at, r.committed_at) < clock_timestamp() - ${BILL_LAG_SECONDS} * interval '1 second'
      -- A bill not there yet is asked for again ten minutes later, so it never holds the batch up.
      AND (r.bill IS NULL OR (r.bill->>'lastTry')::timestamptz < clock_timestamp() - interval '10 minutes')
    ORDER BY r.committed_at LIMIT ${opts.bills ?? 3}`);
  const readBills = async (legIds: string[] | null) => {
    const bindings = legIds?.length ? await db.execute<{ our_id: string; provider_id: string }>(sql`SELECT our_id, provider_id FROM adapter_bindings
      WHERE our_kind = 'leg' AND our_id IN (${sql.join(legIds.map(l => sql`${l}`), sql`, `)})`) : [];
    const bills: LegBill[] = [];
    let readable = !!reads.bill;
    if (reads.bill) for (const b of bindings) {
      const bill = await reads.bill(b.provider_id);
      bills.push(bill);
      if (bill.error) { readable = false; break; }
    }
    return { bills, readable };
  };
  for (const row of due) {
    if (opts.stopped?.()) break;
    await tickItem(owner, "reservations:bill", row.id, async () => {
      const { bills, readable } = await readBills(row.legs);
      const records = bills.reduce((n, b) => n + b.records.length, 0);
      const giveUp = Number(row.ended_seconds) >= BILL_GIVE_UP_SECONDS;
      // A Twilio price not posted yet settles now at the declared rate × the minutes billed (and is asked for again below),
      // rather than holding the call's whole maximum against the day until a day later.
      if (readable && bills.length && bills.some(b => b.pricePending)) {
        const t = billTotal(bills, row.quote);
        await decide(owner, async d => {
          const rows = await d.tx.execute<{ id: string; class: string; scope_keys: string[]; amount: string; command_id: string | null }>(sql`UPDATE reservations
            SET state = 'settled', settled_at = clock_timestamp(), settle_source = 'rated', settled_amount = LEAST(${t.usd}::numeric, amount),
              bill = ${JSON.stringify({ legs: bills, pricePending: true, rated: t.usd, lastTry: new Date().toISOString(), tries: 1 })}::jsonb
            WHERE id = ${row.id} AND state = 'committed' RETURNING id, class, scope_keys, amount::text, command_id`);
          await logEvents(d.tx, "settled", rows, () => ({ source: "rated", amount: t.usd }));
          if (rows.length) report.rated++;
        });
        return;
      }
      if (!(readable && records > 0) && !giveUp) {
        // The bill is not there yet: say when it was last asked for, and ask again later.
        await decide(owner, d => d.tx.execute(sql`UPDATE reservations SET bill = jsonb_build_object('lastTry', clock_timestamp(),
          'tries', COALESCE((bill->>'tries')::int, 0) + 1, 'error', ${bills.find(b => b.error)?.error ?? (readable ? "no-records-yet" : reads.bill ? "unreadable" : "no-bill-reader")}::text)
          WHERE id = ${row.id} AND state = 'committed'`));
        return;
      }
      const billed = readable && records > 0;
      const total = billed ? billTotal(bills, row.quote).usd : null;
      await decide(owner, async d => {
        const rows = await d.tx.execute<{ id: string; class: string; scope_keys: string[]; amount: string; command_id: string | null }>(sql`UPDATE reservations
          SET state = 'settled', settled_at = clock_timestamp(), settle_source = ${billed ? "billed" : "maximum"}, settled_amount = COALESCE(${total}::numeric, amount),
            bill = ${JSON.stringify(billed ? { legs: bills } : { reason: reads.bill ? "no-bill-after-a-day" : "no-bill-reader" })}::jsonb
          WHERE id = ${row.id} AND state = 'committed' RETURNING id, class, scope_keys, amount::text, command_id`);
        await logEvents(d.tx, "settled", rows, () => ({ source: billed ? "billed" : "maximum", amount: total }));
        if (!rows.length) return;
        if (billed) report.billed++; else report.atMaximum++;
        const rate = bills.map(terminationRateOf).find(Boolean);
        if (rate && row.quote?.country) {
          await learnTerminationRate(d.tx, { country: row.quote.country, kind: row.quote.kind ?? "unknown", origin: row.quote.origin ?? "*" }, rate, `from the bill of ${row.id}`);
          report.rates++;
        }
      });
    });
  }
  // A reservation settled `rated` while its price was still to come is settled again from the bill once the price is
  // posted: asked for every ten minutes, for a day; after that the rated amount stands.
  const pending = await db.execute<{ id: string; legs: string[] | null; quote: Quote; settled_amount: string }>(sql`SELECT r.id, ${coveredLegsSql(sql`r`)} AS legs,
      r.quote, r.settled_amount::text FROM reservations r
    WHERE r.class = 'spend' AND r.state = 'settled' AND r.settle_source = 'rated' AND (r.bill->>'pricePending')::boolean
      AND r.settled_at > clock_timestamp() - ${BILL_GIVE_UP_SECONDS} * interval '1 second'
      AND (r.bill->>'lastTry')::timestamptz < clock_timestamp() - interval '10 minutes'
    ORDER BY r.settled_at LIMIT ${opts.bills ?? 3}`);
  for (const row of pending) {
    if (opts.stopped?.() || !reads.bill) break;
    await tickItem(owner, "reservations:true-up", row.id, async () => {
      const { bills, readable } = await readBills(row.legs);
      const priced = readable && bills.length > 0 && !bills.some(b => b.pricePending) && bills.some(b => b.records.length > 0);
      if (!priced) {
        await decide(owner, d => d.tx.execute(sql`UPDATE reservations SET bill = bill || jsonb_build_object('lastTry', clock_timestamp(),
          'tries', COALESCE((bill->>'tries')::int, 0) + 1, 'error', ${bills.find(b => b.error)?.error ?? "price-pending"}::text)
          WHERE id = ${row.id} AND settle_source = 'rated'`));
        return;
      }
      const total = billTotal(bills, row.quote).usd;
      await decide(owner, async d => {
        const rows = await d.tx.execute<{ id: string; class: string; scope_keys: string[]; amount: string; command_id: string | null }>(sql`UPDATE reservations
          SET settle_source = 'billed', settled_amount = ${total}::numeric, settled_at = clock_timestamp(),
            bill = ${JSON.stringify({ legs: bills, ratedWas: Number(row.settled_amount) })}::jsonb
          WHERE id = ${row.id} AND state = 'settled' AND settle_source = 'rated' RETURNING id, class, scope_keys, amount::text, command_id`);
        await logEvents(d.tx, "settled", rows, () => ({ source: "billed", amount: total, ratedWas: Number(row.settled_amount) }));
        if (rows.length) report.trueUps++;
      });
    });
  }
  // An expiry is a statement about our patience: said once, as an alert, and nothing is freed.
  const expired = await db.execute<{ id: string }>(sql`SELECT id FROM reservations WHERE state IN ('held', 'committed') AND expired_at IS NULL
    AND expires_at < clock_timestamp() ORDER BY expires_at LIMIT 20`);
  for (const { id } of expired) await tickItem(owner, "reservations:expired", id, () => decide(owner, async d => {
    const rows = await d.tx.execute<{ id: string; class: string; scope_keys: string[]; amount: string; command_id: string | null; tenant_id: string; client_id: string;
      interaction_id: string; state: string }>(sql`UPDATE reservations SET expired_at = clock_timestamp() WHERE id = ${id} AND expired_at IS NULL
      RETURNING id, class, scope_keys, amount::text, command_id, tenant_id, client_id, interaction_id, state`);
    await logEvents(d.tx, "expired", rows);
    for (const r of rows) {
      await d.event("alert.raised", { kind: "reservation_expired", severity: "page", reservationId: r.id, class: r.class, scopeKeys: r.scope_keys, state: r.state,
        commandId: r.command_id }, { tenantId: r.tenant_id, clientId: r.client_id, interactionId: r.interaction_id });
      report.expired++;
    }
  }));
  return report;
}

/** A declared rate is a FLOOR: a bill may raise a row, never lower it, so a budget errs toward stopping. */
export async function learnTerminationRate(tx: Tx, at: { country: string; kind: string; origin: string }, rate: { usdPerMin: number; incrementSeconds: number },
  note: string): Promise<void> {
  await tx.execute(sql`INSERT INTO call_rates (driver, country, number_kind, origin, component, usd_per_min, increment_seconds, source, samples, observed_at, note)
    VALUES (${driverConfig().id}, ${at.country}, ${at.kind}, ${at.origin}, 'termination', ${rate.usdPerMin}, ${rate.incrementSeconds}, 'billed', 1, clock_timestamp(), ${note})
    ON CONFLICT (driver, country, number_kind, origin, component) DO UPDATE
    SET usd_per_min = GREATEST(call_rates.usd_per_min, EXCLUDED.usd_per_min),
      samples = call_rates.samples + 1,
      source = CASE WHEN EXCLUDED.usd_per_min > call_rates.usd_per_min THEN 'billed' ELSE call_rates.source END,
      note = CASE WHEN call_rates.source = 'declared' AND EXCLUDED.usd_per_min > call_rates.usd_per_min
        THEN EXCLUDED.note || ' (raised the declared ' || call_rates.usd_per_min::text || ')' ELSE call_rates.note END,
      observed_at = clock_timestamp(), updated_at = clock_timestamp()`);
}

export interface ScopeUse { class: ReservationClass; scopeKey: string; cap: number | null; held: number; committed: number; unsettledUnknown: number; settled: number;
  windowStart: string | null }

export async function capReport(q: DbOrTx, tenantId: string): Promise<ScopeUse[]> {
  const p = providerScopes();
  const clients = await q.execute<{ id: string }>(sql`SELECT id FROM clients WHERE tenant_id = ${tenantId}`);
  const keys = [`tenant:${safe(tenantId)}`, ...clients.map(c => `client:${safe(c.id)}`), p.account, p.profile];
  const profile = await readProfileBounds(q);
  const out: ScopeUse[] = [];
  for (const cls of ["spend", "leg-concurrency"] as const) for (const key of keys) {
    if (cls === "spend" && key === p.profile) continue;
    const [scope] = await q.execute<{ cap: number | null }>(sql`SELECT cap::float8 AS cap FROM reservation_scopes WHERE class = ${cls} AND scope_key = ${key}`);
    const cap = scope ? (scope.cap === null ? null : Number(scope.cap)) : defaultCap(cls, key, profile);
    const value = cls === "spend" ? sql`CASE WHEN r.state = 'settled' THEN r.settled_amount ELSE r.amount END` : sql`1`;
    // A leg slot whose leg is over is free now, even before the settle pass marks it.
    const state = cls === "spend" ? sql`r.state` : sql`(CASE WHEN r.state = 'committed' AND ${legEndedSql(sql`r`)} THEN 'settled' ELSE r.state END)`;
    const today = cls === "spend" ? sql`r.window_start = ${windowSql("spend")}` : sql`(r.state <> 'settled' OR r.settled_at >= ${windowSql("spend")})`;
    const [row] = await q.execute<{ held: number; committed: number; unknown: number; settled: number; day: Date }>(sql`SELECT
        COALESCE(sum(${value}) FILTER (WHERE ${state} = 'held'), 0)::float8 AS held,
        COALESCE(sum(${value}) FILTER (WHERE ${state} = 'committed' AND c.state NOT IN ('uncertain', 'unresolved')), 0)::float8 AS committed,
        COALESCE(sum(${value}) FILTER (WHERE ${state} = 'committed' AND c.state IN ('uncertain', 'unresolved')), 0)::float8 AS unknown,
        COALESCE(sum(${value}) FILTER (WHERE ${state} = 'settled'), 0)::float8 AS settled,
        ${windowSql("spend")} AS day
      FROM reservations r LEFT JOIN commands c ON c.id = r.command_id
      WHERE r.class = ${cls} AND r.scope_keys @> ${textArray([key])} AND r.state <> 'released' AND ${today}`);
    out.push({ class: cls, scopeKey: key, cap, held: Number(row.held), committed: Number(row.committed), unsettledUnknown: Number(row.unknown),
      settled: Number(row.settled), windowStart: cls === "spend" ? new Date(row.day).toISOString() : null });
  }
  return out;
}
