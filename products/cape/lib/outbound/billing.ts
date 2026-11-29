import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { readProfileBounds } from "./provider-profile";

/**
 * What a call costs: the bounded maximum a decision reserves (`06` RSV-5), and what the provider billed (plan 03 P4;
 * the bill-reading logic `scripts/harness/telnyx-cost.ts` began with, which now reads through here too).
 *
 * **The maximum (RSV-5).** Every charge the origination can add, at its rate, for the longest the topology lets it
 * last — never an expected cost. A rate comes from `call_rates` (0043: per driver, destination country and number
 * kind, per charge), in the provider's billing increments, rounded up. A destination with no termination rate is
 * priced on Telnyx at the outbound profile's `max_destination_rate` (the install's bound, `ratesFor`): Telnyx refuses
 * any destination dearer than that, so it is a true bound even where we have never been billed. Any other charge
 * with no row is priced at `UNRATED_CHARGE_USD_PER_MIN`, above every per-minute fee either provider lists.
 *
 * **The bill.** Telnyx's detail records, read only: the leg's call-control id (our binding, `v3:…`) is read for its
 * `call_leg_id` and `call_session_id` (`GET /v2/calls/{id}`, which still answers after the call, `is_alive: false`),
 * then each record type that can carry a charge for that leg, filtered by session (seen live:
 * `filter[telnyx_session_id]` on call-control, sip-trunking, recording and webrtc records; `filter[call_session_id]`
 * on conference-participant records), keeping only the records of that leg. Records post minutes after the call; a
 * leg whose bill is not there yet is simply not settled yet.
 *
 * Nothing here talks to a provider by itself: the reads take a JSON getter (the engine wires the setup client of
 * `lib/provider`, the harness its own key), so the driver boundary holds.
 */

/** The default Telnyx outbound profile's `max_destination_rate` (`DEFAULT_TELNYX_OUTBOUND_PROFILE`; a unit test pins the two):
 * what `priceTerms` takes for a termination it was given no rate for. On Telnyx `ratesFor` always gives one, the install's own bound. */
export const UNRATED_TERMINATION_USD_PER_MIN = 0.5;
/** A per-minute charge with no rate row (platform, conference, recording, browser): above every listed fee (Telnyx 0.002–0.004, Twilio 0.0018–0.004). */
export const UNRATED_CHARGE_USD_PER_MIN = 0.01;

export type Charge = "termination" | "platform" | "conference" | "recording" | "browser";
export type NumberKind = "mobile" | "landline" | "other" | "unknown";
/** Where a call comes from, as Telnyx prices it: `local` — the line's number is in the destination's country — or `*`, anywhere else. */
export type Origin = "local" | "*";
/** A call's origin: `local` when the line and the destination are numbers of the same country (0046). */
export const originOf = (lineCountry: string | null, destinationCountry: string | null): Origin =>
  lineCountry && destinationCountry && lineCountry === destinationCountry ? "local" : "*";
/** `note`: where a looked-up price came from — its price list entry's name and the prefix the number matched (0081). */
export interface Rate { usdPerMin: number; incrementSeconds: number; source: string; note?: string }
/** One term of the maximum: a charge, how many of it run at once, and for how long at most. */
export interface Term { charge: Charge; count: number; seconds: number }
export interface QuoteLine extends Term { usdPerMin: number; billedMinutes: number; source: string; usd: number; note?: string }
export interface Quote { usd: number; lines: QuoteLine[]; country: string | null; kind: NumberKind; origin: Origin }

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** The bounded maximum of `terms` at `rates` (pure; a missing rate is priced at its unrated bound). */
export function priceTerms(terms: Term[], rates: Partial<Record<Charge, Rate>>, at: { country: string | null; kind: NumberKind; origin?: Origin }): Quote {
  const lines = terms.map(t => {
    const rate = rates[t.charge] ?? { usdPerMin: t.charge === "termination" ? UNRATED_TERMINATION_USD_PER_MIN : UNRATED_CHARGE_USD_PER_MIN, incrementSeconds: 60,
      source: "unrated-bound" };
    const increments = Math.ceil(Math.max(0, t.seconds) / rate.incrementSeconds);
    const billedMinutes = round6(increments * rate.incrementSeconds / 60);
    return { ...t, usdPerMin: rate.usdPerMin, billedMinutes, source: rate.source, usd: round6(billedMinutes * rate.usdPerMin * t.count),
      ...(rate.note ? { note: rate.note } : {}) };
  });
  return { usd: round6(lines.reduce((s, l) => s + l.usd, 0)), lines, country: at.country, kind: at.kind, origin: at.origin ?? "*" };
}

/**
 * Each charge's rate for a destination: the most specific row of `call_rates` — this country before any country,
 * this kind of number before any kind, this origin (0046: `local`, from a number in the destination's country) before
 * any origin — for this driver. Charges with no row are left out (priced at their bound).
 *
 * 0081: given the number dialled and the line it is dialled from (`numbers`), a country whose price list the provider
 * gave (`call_rate_prefixes`) prices the termination at THAT number's entry (`prefixRate`) — a UK mobile at the mobile
 * price, not at the dearest premium prefix of the country. A bill still only raises it: a `billed` or `cdr` rate for the
 * destination's kind and origin, if dearer, is the rate (the orchestrator's ruling).
 *
 * 0099: on Telnyx a destination with no termination rate is priced at the install's outbound profile's
 * `max_destination_rate` (Settings → Calling; `readProfileBounds`), the dearest rate Telnyx lets the call have.
 */
export async function ratesFor(q: DbOrTx, driver: string, country: string | null, kind: NumberKind, origin: Origin = "*",
  numbers?: { to: string; from: string | null }): Promise<Partial<Record<Charge, Rate>>> {
  const rows = await q.execute<{ component: Charge; usd_per_min: string; increment_seconds: number; source: string }>(sql`SELECT DISTINCT ON (component)
      component, usd_per_min::text, increment_seconds, source FROM call_rates
    WHERE driver = ${driver} AND (country = ${country ?? "*"} OR country = '*') AND (number_kind = ${kind} OR number_kind = '*')
      AND (origin = ${origin} OR origin = '*')
    ORDER BY component, (country = '*'), (number_kind = '*'), (origin = '*')`);
  const rates: Partial<Record<Charge, Rate>> = Object.fromEntries(rows.map(r => [r.component, { usdPerMin: Number(r.usd_per_min), incrementSeconds: r.increment_seconds,
    source: r.source }]));
  const listed = numbers && country ? await prefixRate(q, driver, country, numbers.to, numbers.from) : null;
  if (listed) {
    const [billed] = await q.execute<{ usd_per_min: string; increment_seconds: number; source: string }>(sql`SELECT usd_per_min::text, increment_seconds, source
      FROM call_rates WHERE driver = ${driver} AND component = 'termination' AND source IN ('billed', 'cdr') AND country = ${country}
        AND (number_kind = ${kind} OR number_kind = '*') AND (origin = ${origin} OR origin = '*')
      ORDER BY usd_per_min DESC LIMIT 1`);
    rates.termination = billed && Number(billed.usd_per_min) > listed.usdPerMin
      ? { usdPerMin: Number(billed.usd_per_min), incrementSeconds: billed.increment_seconds, source: billed.source } : listed;
  }
  if (!rates.termination && driver === "telnyx")
    rates.termination = { usdPerMin: (await readProfileBounds(q)).maxDestinationRate, incrementSeconds: 60, source: "unrated-bound" };
  return rates;
}

/** 0081: one entry of a provider's outbound price list — its destination prefixes, the origination prefixes it applies to
 * (none: any origin), its price per minute and its name. */
export interface PriceListEntry { destinationPrefixes: string[]; originationPrefixes: string[]; usdPerMin: number; friendlyName: string | null }
/** A live read of a country's outbound price list (Twilio: its Pricing API), or null where it lists none in USD. */
export type TerminationLookup = (country: string) => Promise<{ entries: PriceListEntry[]; sourceUrl: string } | null>;

const digitsOf = (e164: string | null) => (e164 ?? "").replace(/\D/g, "");
/**
 * 0081: the price of THIS number from THIS line, from the provider's price list for its country — the entries that apply
 * from the calling line (its own origination prefixes, or any origin); among them, an entry for the line's own prefixes
 * first (Twilio: "From Twilio-za" before "from anywhere"), then the longest destination prefix the number starts with.
 * A number no entry matches is priced at the dearest entry that applies (a bound). Null: no price list for the country.
 */
export async function prefixRate(q: DbOrTx, driver: string, country: string, to: string, from: string | null): Promise<Rate | null> {
  const [row] = await q.execute<{ destination_prefix: string | null; usd_per_min: string; increment_seconds: number; source: string; friendly_name: string | null;
    matched: boolean }>(sql`WITH applicable AS (SELECT destination_prefix, origination, usd_per_min, increment_seconds, source, friendly_name
      FROM call_rate_prefixes WHERE driver = ${driver} AND country = ${country}
        AND (cardinality(origination) = 0 OR EXISTS (SELECT 1 FROM unnest(origination) o WHERE ${digitsOf(from)} LIKE o || '%')))
    SELECT * FROM (SELECT destination_prefix, usd_per_min::text, increment_seconds, source, friendly_name, TRUE AS matched, cardinality(origination) > 0 AS own,
        length(destination_prefix) AS len, usd_per_min AS price FROM applicable WHERE ${digitsOf(to)} LIKE destination_prefix || '%'
      UNION ALL
      SELECT NULL, usd_per_min::text, increment_seconds, source, friendly_name, FALSE, FALSE, 0, usd_per_min FROM applicable) c
    ORDER BY matched DESC, own DESC, len DESC, price DESC LIMIT 1`);
  if (!row) return null;
  const name = row.friendly_name?.replace(/^Programmable Outbound Minute - /, "") ?? null;
  return { usdPerMin: Number(row.usd_per_min), incrementSeconds: row.increment_seconds, source: row.source,
    note: row.matched ? `${name ?? "price list"} (+${row.destination_prefix})` : `${name ?? "price list"}: dearest of the country, no prefix matched` };
}

/** 0081: whether the provider's price list for the country is kept (and when it was read). */
export async function priceListAge(q: DbOrTx, driver: string, country: string): Promise<{ listed: boolean; observedAt: string | null }> {
  const [row] = await q.execute<{ at: Date | null }>(sql`SELECT min(observed_at) AS at FROM call_rate_prefixes WHERE driver = ${driver} AND country = ${country}`);
  return { listed: !!row?.at, observedAt: row?.at ? new Date(row.at).toISOString() : null };
}

// ---------------------------------------------------------------- the bill (Telnyx detail records)

/** A JSON GET against the provider's REST API (`/v2/...`). */
export type JsonGet = (path: string, query?: Record<string, string>) => Promise<unknown>;
export interface BillRecord { type: string; id: string; cost: number; currency: string; billedSeconds: number | null; rate: number | null;
  direction: string | null; country: string | null; tnType: string | null }
export interface LegBill { callControlId: string; callLegId: string | null; records: BillRecord[]; usd: number; error?: string;
  /** Twilio (review I1): the charges the records cover — a Call's `price` is its own minutes (termination or the browser
   * leg's, and no separate platform fee). The quote's other charges (conference seats, the recording) are added at their
   * rate × the call's billed minutes. Absent on Telnyx: there the records are the whole bill. */
  covers?: Charge[];
  /** Twilio: the call's duration in seconds, and whether its price is still to come (`price` not posted yet). */
  seconds?: number; pricePending?: boolean }

/** The record types that can carry a charge for one leg, and the filter each is read by. */
export const LEG_RECORD_TYPES: { type: string; filter: "telnyx_session_id" | "call_session_id" }[] = [
  { type: "call-control", filter: "telnyx_session_id" }, { type: "sip-trunking", filter: "telnyx_session_id" },
  { type: "recording", filter: "telnyx_session_id" }, { type: "webrtc", filter: "telnyx_session_id" },
  { type: "conference-participant", filter: "call_session_id" },
];
/** Every record type `costSince` sums (the harness's E8 measure). */
export const COST_RECORD_TYPES = ["call-control", "conference", "conference-participant", "recording", "webrtc", "tts", "sip-trunking", "media-streaming",
  "noise-suppression"];

const num = (v: unknown): number | null => { const n = Number(v); return v === null || v === undefined || v === "" || !Number.isFinite(n) ? null : n; };
const str = (v: unknown): string | null => typeof v === "string" && v ? v : null;
function toRecord(type: string, r: Record<string, unknown>): BillRecord {
  return { type, id: String(r.id ?? r.uuid ?? ""), cost: num(r.cost) ?? 0, currency: String(r.currency ?? "USD"), billedSeconds: num(r.billed_sec), rate: num(r.rate),
    direction: str(r.direction), country: str(r.country_iso), tnType: str(r.tn_type) };
}
/** Whether a record is about this leg (the records of a session can be several legs'). */
export const recordOfLeg = (r: Record<string, unknown>, legId: string) => r.id === legId || r.telnyx_leg_id === legId || r.call_leg_id === legId;

/**
 * One leg's bill: its ids from the call read, then its records of each type. `pace` waits between requests (the
 * detail-records endpoint answers 429 after a handful of quick reads, seen). A read that fails leaves
 * `error` set and the leg unbilled — never a partial total presented as the bill.
 */
export async function telnyxLegBill(get: JsonGet, callControlId: string, pace: () => Promise<void> = async () => {}): Promise<LegBill> {
  const out: LegBill = { callControlId, callLegId: null, records: [], usd: 0 };
  try {
    const call = ((await get(`/v2/calls/${encodeURIComponent(callControlId)}`)) as { data?: { call_leg_id?: string; call_session_id?: string } }).data;
    const legId = str(call?.call_leg_id), sessionId = str(call?.call_session_id);
    if (!legId || !sessionId) return { ...out, error: "call_ids_unread" };
    out.callLegId = legId;
    for (const { type, filter } of LEG_RECORD_TYPES) {
      await pace();
      const body = (await get("/v2/detail_records", { "filter[record_type]": type, [`filter[${filter}]`]: sessionId, "page[size]": "50" })) as { data?: Record<string, unknown>[] };
      for (const r of body.data ?? []) if (recordOfLeg(r, legId)) out.records.push(toRecord(type, r));
    }
  } catch (error) {
    return { ...out, error: error instanceof Error ? error.message.slice(0, 200) : String(error) };
  }
  out.usd = round6(out.records.reduce((s, r) => s + r.cost, 0));
  return out;
}

// ---------------------------------------------------------------- the bill (Twilio's Call resource)

/** What the Twilio bill reads of one Call resource (`lib/driver/twilio`'s read); null is its 404. */
export interface TwilioCallPrice { status: string; price: string | null; priceUnit: string | null; duration: string | null }
const TWILIO_FINAL = ["completed", "busy", "failed", "no-answer", "canceled"];
/** A Twilio Call's price covers its own minutes: the customer's termination (and any per-leg fee), or the browser leg's. */
export const TWILIO_CALL_COVERS: Charge[] = ["termination", "platform", "browser"];

/**
 * Review I1 (tw-parity): one leg's bill on Twilio — the Call resource's `price` (negative, in `price_unit`),
 * posted once the call is over, sometimes minutes later. Until it is, the leg says so (`pricePending`) with its duration;
 * a call still up, another currency, a 404 or a failed read is no bill (`error`), never a total of zero.
 */
export async function twilioLegBill(read: (callSid: string) => Promise<TwilioCallPrice | null>, callSid: string): Promise<LegBill> {
  const out: LegBill = { callControlId: callSid, callLegId: callSid, records: [], usd: 0, covers: TWILIO_CALL_COVERS };
  try {
    const call = await read(callSid);
    if (!call) return { ...out, error: "call_not_found" };
    if (!TWILIO_FINAL.includes(call.status)) return { ...out, error: "call_not_over" };
    const seconds = Math.max(0, num(call.duration) ?? 0);
    const price = num(call.price);
    if (price === null) return { ...out, seconds, pricePending: true };
    if (call.priceUnit !== "USD") return { ...out, error: `price_unit_${call.priceUnit ?? "none"}` };
    const cost = round6(Math.abs(price));
    return { ...out, seconds, pricePending: false, usd: cost,
      records: [{ type: "call", id: callSid, cost, currency: "USD", billedSeconds: seconds, rate: null, direction: null, country: null, tnType: null }] };
  } catch (error) {
    return { ...out, error: error instanceof Error ? error.message.slice(0, 200) : String(error) };
  }
}

// ---------------------------------------------------------------- an unrated destination (review I2, REVIEW-2 IA)

/** A looked-up rate is read again after this many days (REVIEW-2 m4); a declared, billed or cdr row never is. */
export const LOOKED_UP_REFRESH_DAYS = 30;

let assumeUnbounded = false;
/** Test seam (refused in production): every driver treated as Twilio is — no ceiling on the unrated bound — so a
 * Telnyx test world can show the rate check (`lib/outbound/rate-warm.ts` `configureTerminationLookup` sets it). */
export function testOnlyAssumeUnbounded(on: boolean): void {
  if (on && process.env.NODE_ENV === "production") throw new Error("assumeUnbounded is a test seam: never in production");
  assumeUnbounded = on;
}

/** Whether the unrated termination bound is a true ceiling on this driver: Telnyx's outbound profile refuses anything
 * dearer (`max_destination_rate`); Twilio has no such ceiling, so a destination with no rate is never priced at it. */
export const unratedIsBounded = (driver: string) => !assumeUnbounded && driver === "telnyx";

/** Whether this driver has a termination rate for the country (its own row, a row for every country, or — 0081 — the
 * provider's price list for it). */
export async function terminationRated(q: DbOrTx, driver: string, country: string | null): Promise<boolean> {
  const rows = await q.execute(sql`SELECT 1 FROM call_rates WHERE driver = ${driver} AND component = 'termination'
    AND (country = ${country ?? "*"} OR country = '*')
    UNION ALL SELECT 1 FROM call_rate_prefixes WHERE driver = ${driver} AND country = ${country ?? "*"} LIMIT 1`);
  return rows.length > 0;
}

/** The harness's E8 measure: every record of `types` that started in the window, summed per type (newest first, ≤ 10 pages of 50). */
export async function costSince(get: JsonGet, since: number, until = Infinity, types = COST_RECORD_TYPES) {
  const out: Record<string, { records: number; cost: number; currency: Set<string> }> = {};
  for (const type of types) {
    const t = out[type] = { records: 0, cost: 0, currency: new Set<string>() };
    for (let page = 1; page <= 10; page++) {
      let rows: Array<Record<string, unknown>>;
      try { rows = ((await get("/v2/detail_records", { "filter[record_type]": type, "page[size]": "50", "page[number]": String(page) })) as { data?: typeof rows }).data ?? []; }
      catch (error) { t.currency.add(`error ${error instanceof Error ? error.message : String(error)}`); break; }
      let older = 0;
      for (const r of rows) {
        const at = Date.parse(String(r.started_at ?? r.created_at ?? r.joined_at ?? r.finished_at ?? ""));
        if (Number.isNaN(at) || at < since) { older++; continue; }
        if (at > until) continue;
        t.records++;
        t.cost += Number(r.cost ?? 0) || 0;
        if (r.currency) t.currency.add(String(r.currency));
      }
      if (rows.length < 50 || older === rows.length) break;
    }
  }
  return out;
}

/**
 * The termination rate a bill shows for a destination (an outbound `sip-trunking` record's per-minute `rate`), or
 * null. The settle job keeps the dearest it has seen per destination as a `billed` row of `call_rates`.
 */
export function terminationRateOf(bill: LegBill): { usdPerMin: number; incrementSeconds: number } | null {
  const rec = bill.records.filter(r => r.type === "sip-trunking" && r.direction === "outbound" && r.rate !== null && r.rate > 0 && r.currency === "USD");
  if (!rec.length) return null;
  return { usdPerMin: Math.max(...rec.map(r => r.rate!)), incrementSeconds: 60 };
}
