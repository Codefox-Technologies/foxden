import { and, eq, inArray, sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { consentRecords } from "@/lib/db/schema/outbound";
import { numbers } from "@/lib/db/schema/scope";
import { tenantZone } from "@/lib/reports/reporting-zone";
import { newId } from "@/lib/ids";
import { readCallingSettings } from "@/lib/admin/calling";
import { driverConfig } from "@/lib/driver/config";
import { admitCall, type AdmissionFacts, type AdmissionReason, type Purpose } from "@/lib/outbound/admission";
import { calleeZone } from "@/lib/outbound/callbacks";
import { RULE_WORDS } from "@/lib/outbound/rule-words";
import { outboundSelfDial, relationshipFacts, salesFacts } from "@/lib/engine/outbound";
import { notHomeWords, ROW_REASON_WORDS, type ListPurpose, type RowReason, type SalesBasis } from "./types";
import type { MappedRow, RowNumber } from "./rows";

/**
 * Plan 03 P6: the scrub at load — **the lawful-call admission's own rules about the number and the relationship, run
 * on every number of every row, without the clock** (`admitCall`, `lib/outbound/admission.ts`, on facts read the way
 * `admissionFacts` reads them). What it judges:
 *  - the number: valid, its country on Settings → Calling's list (and, for sales, the home country: 0100), not our own;
 *  - a duplicate: within the file (the first row keeps it), and in `client` mode against this client's open leads on
 *    its other ready lists;
 *  - do not call, at the tenant's and the client's scope;
 *  - the basis the list's kind of call needs: "Returning a call" a call in within 30 days; "Service" a customer record
 *    or a call in within 90 days; "Sales" a recorded "no" refuses it, and then — as the list declares — the evidence
 *    ledger (consent on a call; an existing customer the registry cleared) or D9, Codefox's own setting.
 * What it leaves to the call: the hours (the line's, the SA sales window), who may make the kind of call, the caller
 * ID, the bounds — they depend on the moment and the agent, and the admission judges them at every dial.
 *
 * A number that fails stays on its lead as inactive (with why); a row with no active number is rejected with the
 * furthest any of its numbers got. Facts are read in bulk: only numbers the client has any history with (a consent
 * or customer record, a call in within 90 days, a registry answer) are read one by one, through the admission's own
 * readers (`salesFacts`, `relationshipFacts`), so the scrub cannot drift from the admission.
 */
export interface ScrubList {
  id: string; name: string; tenantId: string; clientId: string; purpose: ListPurpose; salesBasis: SalesBasis | null; dedupe: "list" | "client";
  importCustomers: boolean; recordedBy: string;
}
export interface ScrubContext {
  list: ScrubList;
  countries: string[];
  /** 0100: the tenant's home country: where a national number is read, and the only one a sales list may call. */
  homeCountry: string;
  /** 0081: whether special-rate numbers may be called (Settings → Calling). */
  specialRateNumbers?: boolean;
  ownNumbers: Set<string>;
  selfDial: string | null;
  lineZone: string;
  /** Numbers seen earlier in this file, and the row that kept each. */
  seen: Map<string, number>;
  /** Numbers this list has recorded a customer for already. */
  imported: Map<string, string>;
}
export interface ScrubbedNumber extends RowNumber { active: boolean; reason: RowReason | null; words: string | null; zone: string; zoneSource: "number" | "line" }
export interface ScrubbedRow {
  row: MappedRow;
  accepted: boolean;
  reason: RowReason | null;
  detail: string | null;
  numbers: ScrubbedNumber[];
  customerRecordId: string | null;
  customersRecorded: number;
}

export async function scrubContext(tx: Tx, list: ScrubList): Promise<ScrubContext> {
  const settings = await readCallingSettings(tx, list.tenantId);
  const own = await tx.select({ e164: numbers.e164 }).from(numbers);
  return { list, countries: settings.countries, homeCountry: settings.homeCountry, specialRateNumbers: settings.specialRateNumbers, ownNumbers: new Set(own.map(n => n.e164)), selfDial: outboundSelfDial(),
    lineZone: await tenantZone(list.tenantId, tx), seen: new Map(), imported: new Map() };
}

/** How far a number got (a row's reason is its furthest number's). */
const RANK: Record<RowReason, number> = { empty: 0, missing_name: 0, invalid_number: 1, country_not_allowed: 2, not_za: 2, own_number: 2, duplicate: 3, suppressed: 4, no_basis: 5 };
const BASIS_REASONS: AdmissionReason[] = ["no_recent_contact", "not_a_customer", "consent_refused", "no_consent", "registry_not_cleared"];
// 0081's rate rules: a number Cape never dials is a number it can't dial, said with the rule's own words.
const NUMBER_REASONS: Partial<Record<AdmissionReason, RowReason>> = { invalid_number: "invalid_number", country_not_allowed: "country_not_allowed",
  sales_not_home: "not_za", own_number: "own_number", premium_rate: "invalid_number", special_rate: "invalid_number" };

export async function scrubRows(tx: Tx, ctx: ScrubContext, rows: MappedRow[]): Promise<ScrubbedRow[]> {
  const { list } = ctx;
  const named = rows.filter(r => r.name);
  const e164s = [...new Set(named.flatMap(r => r.numbers.flatMap(n => (n.dialled ? [n.dialled.e164] : []))))];
  // The file's evidence, recorded before anything is judged (a Service list's customers are its basis).
  const recorded = list.importCustomers ? await recordCustomers(tx, ctx, named) : new Map<number, { id: string; created: number }>();
  const [{ at }] = await tx.execute<{ at: Date }>(sql`SELECT clock_timestamp() AS at`);
  const now = new Date(at);
  const suppressed = new Map<string, string[]>();
  if (e164s.length) for (const s of await tx.execute<{ e164: string; id: string }>(sql`SELECT e164, id FROM suppression_entries
    WHERE tenant_id = ${list.tenantId} AND e164 = ANY(${pgArray(e164s)}::text[]) AND removed_at IS NULL
      AND effective_at <= clock_timestamp() AND (expires_at IS NULL OR expires_at > clock_timestamp())
      AND (scope = 'tenant' OR (scope = 'client' AND scope_id = ${list.clientId}))`)) suppressed.set(s.e164, [...(suppressed.get(s.e164) ?? []), s.id]);
  const elsewhere = new Map<string, string>();
  if (list.dedupe === "client" && e164s.length) for (const d of await tx.execute<{ e164: string; name: string }>(sql`SELECT DISTINCT ON (ln.e164) ln.e164, l.name
    FROM lead_numbers ln JOIN leads ld ON ld.id = ln.lead_id JOIN lists l ON l.id = ld.list_id
    WHERE ln.client_id = ${list.clientId} AND ln.e164 = ANY(${pgArray(e164s)}::text[]) AND ld.list_id <> ${list.id} AND ld.state <> 'done' AND l.state = 'ready'
    ORDER BY ln.e164, l.created_at`)) elsewhere.set(d.e164, d.name);
  // Numbers this client has any history with: only these need the admission's own per-number reads.
  const known = new Set<string>();
  if (e164s.length) for (const k of await tx.execute<{ e164: string }>(sql`SELECT e164 FROM consent_records WHERE tenant_id = ${list.tenantId}
      AND client_id = ${list.clientId} AND e164 = ANY(${pgArray(e164s)}::text[])
    UNION SELECT cn.e164 FROM caller_numbers cn JOIN interactions i ON i.id = cn.interaction_id WHERE i.tenant_id = ${list.tenantId}
      AND i.client_id = ${list.clientId} AND i.direction = 'inbound' AND cn.number_class = 'presented' AND cn.e164 = ANY(${pgArray(e164s)}::text[])
      AND i.started_at > clock_timestamp() - interval '90 days'
    UNION SELECT e164 FROM registry_clearances WHERE tenant_id = ${list.tenantId} AND e164 = ANY(${pgArray(e164s)}::text[])`)) known.add(k.e164);
  const base = await salesFacts(tx, { tenantId: list.tenantId, clientId: list.clientId, to: null }, now);
  const noHistory = { relationship: { lastInbound: null, cited: null }, sales: { ...base, consent: null, existingCustomer: null, registryClearedUntil: null } };
  const history = new Map<string, Pick<AdmissionFacts, "relationship" | "sales">>();
  for (const e164 of e164s) if (known.has(e164)) history.set(e164, {
    relationship: await relationshipFacts(tx, { tenantId: list.tenantId, clientId: list.clientId, to: e164, at: now }),
    sales: await salesFacts(tx, { tenantId: list.tenantId, clientId: list.clientId, to: e164 }, now) });

  const open = { open: true, basis: "weekly" as const, localDate: "", localTime: "", calendarId: "scrub", detail: null };
  return rows.map(row => {
    const customer = recorded.get(row.row) ?? null;
    if (!row.name) return { row, accepted: false, reason: "missing_name", detail: null, numbers: [], customerRecordId: null, customersRecorded: 0 };
    const out: ScrubbedNumber[] = [];
    for (const n of row.numbers) {
      if (!n.dialled) { out.push({ ...n, active: false, reason: "invalid_number", words: n.problem === "scientific"
        ? "Excel shortened this number (it reads like 2.78E+10); format the column as text and save the file again." : "not a number we can dial",
        zone: ctx.lineZone, zoneSource: "line" }); continue; }
      const { e164, country } = n.dialled;
      const zone = calleeZone(country, ctx.lineZone);
      const h = history.get(e164) ?? noHistory;
      // A sales list that rests on the evidence ledger is judged on the ledger alone, never on D9.
      const sales = list.purpose === "sales" && list.salesBasis === "evidence" ? { ...h.sales, ownB2b: null } : h.sales;
      const facts: AdmissionFacts = { outboundCountries: ctx.countries, homeCountry: ctx.homeCountry, specialRateNumbers: ctx.specialRateNumbers, enabledPurposes: [list.purpose], ownNumbers: ctx.ownNumbers.has(e164) ? [e164] : [],
        selfDialE164: ctx.selfDial, instanceDriver: driverConfig().id, callerId: { numberId: "scrub", clientId: list.clientId, driver: driverConfig().id },
        suppression: { matched: (suppressed.get(e164) ?? []).map(id => ({ id, version: 0, scope: "client" })), version: 0 },
        window: open, salesWindow: { ...open, profile: "za-cpa-2011" }, requestedTime: null, relationship: h.relationship, sales,
        bounds: { liveOutbound: 0, liveOriginations: 0, recent: 0, limits: { liveCalls: 1, originations: 1, dialsPerDay: 1 } }, openCalls: 0 };
      const verdict = admitCall({ phase: "decision", at: now, tenantId: list.tenantId, clientId: list.clientId, purpose: list.purpose as Purpose, to: e164,
        fromNumberId: "scrub", evidence: customer ? { kind: "existing-customer", ref: customer.id } : null }, facts);
      const numberRule = verdict.reasons.find(r => NUMBER_REASONS[r]) ?? null;
      const numberReason = numberRule ? NUMBER_REASONS[numberRule]! : null;
      let reason: RowReason | null = numberReason, words: string | null = numberReason === "not_za" ? notHomeWords(ctx.homeCountry)
        : numberRule === "premium_rate" || numberRule === "special_rate" ? RULE_WORDS[numberRule] : numberReason ? ROW_REASON_WORDS[numberReason] : null;
      if (!reason) {
        const first = ctx.seen.get(e164);
        if (first !== undefined && first !== row.row) { reason = "duplicate"; words = `the same number as row ${first}`; }
        else if (elsewhere.has(e164)) { reason = "duplicate"; words = `already on the list “${elsewhere.get(e164)}”`; }
      }
      if (!reason && verdict.reasons.includes("suppressed")) { reason = "suppressed"; words = "on the do-not-call list"; }
      const basis = verdict.reasons.find(r => BASIS_REASONS.includes(r));
      if (!reason && basis) { reason = "no_basis"; words = list.purpose === "sales" && list.salesBasis === "own-b2b" && basis === "no_consent"
        ? "Codefox’s own B2B sales setting (D9) isn’t on for this client, and there’s no consent on record." : RULE_WORDS[basis] ?? basis; }
      if (!ctx.seen.has(e164)) ctx.seen.set(e164, row.row);
      out.push({ ...n, active: !reason, reason, words, zone: zone.zone, zoneSource: zone.source });
    }
    const active = out.filter(n => n.active);
    const detail = out.filter(n => !n.active).map(n => `${n.dialled?.display ?? `“${n.raw}”`}: ${n.words}`).join("; ") || null;
    if (active.length) return { row, accepted: true, reason: null, detail, numbers: out, customerRecordId: customer?.id ?? null, customersRecorded: customer?.created ?? 0 };
    const worst = out.reduce<RowReason>((w, n) => (n.reason && RANK[n.reason] > RANK[w] ? n.reason : w), "invalid_number");
    return { row, accepted: false, reason: worst, detail: out.length ? detail : "No number in the row.", numbers: out, customerRecordId: customer?.id ?? null,
      customersRecorded: customer?.created ?? 0 };
  });
}

/**
 * The one kind of evidence a file can carry: each row's customer reference, recorded as an existing customer of the
 * list's client (`consent_records`, `source = 'import'`, the list named, by the admin who mapped it) — only for rows
 * with a name, a reference and a number we can dial, and never twice for one number (a record already in the ledger
 * is used as it is). Consent is never recorded from a file.
 */
async function recordCustomers(tx: Tx, ctx: ScrubContext, rows: MappedRow[]): Promise<Map<number, { id: string; created: number }>> {
  const { list } = ctx;
  const wanted = rows.filter(r => r.reference && r.numbers.some(n => n.dialled));
  const e164s = [...new Set(wanted.flatMap(r => r.numbers.flatMap(n => (n.dialled ? [n.dialled.e164] : []))))];
  if (!e164s.length) return new Map();
  const existing = new Map<string, string>();
  for (const c of await tx.select({ id: consentRecords.id, e164: consentRecords.e164 }).from(consentRecords).where(and(eq(consentRecords.tenantId, list.tenantId),
    eq(consentRecords.clientId, list.clientId), eq(consentRecords.kind, "existing-customer"), eq(consentRecords.outcome, "given"), inArray(consentRecords.e164, e164s)))
    .orderBy(consentRecords.recordedAt)) if (!existing.has(c.e164)) existing.set(c.e164, c.id);
  const out = new Map<number, { id: string; created: number }>();
  const inserts: (typeof consentRecords.$inferInsert)[] = [];
  for (const r of wanted) {
    let id: string | null = null, created = 0;
    for (const n of r.numbers) {
      if (!n.dialled) continue;
      const e164 = n.dialled.e164;
      let rec = existing.get(e164) ?? ctx.imported.get(e164);
      if (!rec) {
        rec = newId("cns");
        inserts.push({ id: rec, tenantId: list.tenantId, clientId: list.clientId, e164, kind: "existing-customer", outcome: "given", source: "import",
          reference: r.reference!, recordedBy: list.recordedBy, listId: list.id });
        ctx.imported.set(e164, rec); created++;
      }
      id ??= rec;
    }
    if (id) out.set(r.row, { id, created });
  }
  if (inserts.length) await tx.insert(consentRecords).values(inserts);
  return out;
}

/** A Postgres text-array literal, bound as one parameter (`= ANY($1::text[])`); the values are E.164 numbers. */
const pgArray = (xs: string[]) => `{${xs.map(x => `"${x.replace(/["\\]/g, "\\$&")}"`).join(",")}}`;
