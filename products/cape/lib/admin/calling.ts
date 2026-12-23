import { and, desc, eq, sql } from "drizzle-orm";
import { getCountries, getExampleNumber } from "libphonenumber-js/max";
import mobileExamples from "libphonenumber-js/examples.mobile.json";
import { z } from "zod/v3";
import { db, type DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { admissionOverrides, consentRecords, outboundSettings } from "@/lib/db/schema/outbound";
import { clients, numbers } from "@/lib/db/schema/scope";
import { driverConfig } from "@/lib/driver/config";
import { env } from "@/lib/config/env";
import { newId } from "@/lib/ids";
import type { LineReason } from "@/lib/outbound/line-choice";
import { DIAL_PURPOSES, type Purpose } from "@/lib/outbound/admission";
import { normaliseDialled } from "@/lib/outbound/number";
import { SA_SALES_PROFILE } from "@/lib/outbound/window";
import { displayCallerNumber } from "@/lib/calls/display";
import { holidayPreview } from "./hours";
import { capReport, PROVIDER_CAP_RANGE, providerDailyLimitUsd, providerScopes, type ScopeUse } from "@/lib/executor/reservations";
import { CALL_LENGTH, DEFAULT_OUTBOUND_LIMITS, effectiveLimits, LIMIT_RANGES, readLimits, type OutboundLimits } from "@/lib/outbound/limits";
import { originOf, terminationRated, unratedIsBounded } from "@/lib/outbound/billing";
import { countryOf } from "@/lib/outbound/number";
import { DEFAULT_TELNYX_OUTBOUND_PROFILE, PROFILE_BOUND_RANGES, readProfileBounds, type OutboundProfileBounds } from "@/lib/outbound/provider-profile";
import { providerCountries, type CountryPermission } from "@/lib/outbound/provider-countries";
import { logAccess } from "./access-log";
import { listOutcomeSets, usableOutboundSet } from "@/lib/campaigns/outcome-sets";

/**
 * This module only edits and reads what `lib/outbound/admission.ts` decides on. `admission_overrides` is append-only.
 * Every change writes its access-log row in the same transaction.
 */
export type Team = "agent" | "lead";
export interface CallingSettings { countries: string[];
  /** Null: the oldest line. The column keeps its first name, `default_number_id`. */
  defaultNumberId: string | null; purposes: Record<Team, Purpose[]>;
  /** 0081: the longest an outbound call may last, in minutes (`CALL_LENGTH`). */
  maxCallMinutes: number;
  specialRateNumbers: boolean;
  outcomeSetId: string | null;
  /** Also the only country sales calls may go to. */
  homeCountry: string;
  /** Off: the strict rules. On, a call an agent makes herself that is not sales needs no reason, hours or relationship. */
  anyNumber: boolean;
  /** Off, no call is refused for daily spend, while every call still sets its amount aside and is settled. */
  dailyBudget: boolean }
/**
 * A tenant with no row: calls to South Africa only, which is also the home country; returning calls and service calls only, as
 * sales is off until an admin switches it on for a team; no special-rate numbers; agents may call any number.
 */
export const DEFAULT_CALLING: CallingSettings = { countries: ["ZA"], defaultNumberId: null, purposes: { agent: ["reply", "service"], lead: ["reply", "service"] },
  maxCallMinutes: CALL_LENGTH.defaultMinutes, specialRateNumbers: false, outcomeSetId: null, homeCountry: "ZA", anyNumber: true, dailyBudget: true };

export function teamOf(user: { role: string; teamLead?: boolean | null }): Team {
  return user.role === "admin" || user.teamLead ? "lead" : "agent";
}

export async function readCallingSettings(q: DbOrTx, tenantId: string): Promise<CallingSettings> {
  const [row] = await q.select().from(outboundSettings).where(eq(outboundSettings.tenantId, tenantId));
  if (!row) return DEFAULT_CALLING;
  const purposes = (list: unknown) => (Array.isArray(list) ? list : []).filter((p): p is Purpose => (DIAL_PURPOSES as readonly string[]).includes(p));
  return { countries: row.countries, defaultNumberId: row.defaultNumberId, purposes: { agent: purposes(row.purposes.agent), lead: purposes(row.purposes.lead) },
    maxCallMinutes: row.maxCallMinutes, specialRateNumbers: row.specialRateNumbers, outcomeSetId: row.outcomeSetId, homeCountry: row.homeCountry,
    anyNumber: row.anyNumber, dailyBudget: row.dailyBudget };
}

export async function homeCountryOf(q: DbOrTx, tenantId: string): Promise<string> {
  return (await readCallingSettings(q, tenantId)).homeCountry;
}

/** Unset on every customer instance. */
export function ownSalesAllowed(): boolean { return env().CAPE_OWN_B2B_SALES === "allowed"; }

export interface OwnSalesSetting { id: string; state: "on" | "off" | "expired"; reason: string; setBy: string; setAt: string; expiresAt: string | null;
  clientId: string | null; clientName: string | null }
export async function ownSalesSetting(q: DbOrTx, tenantId: string): Promise<OwnSalesSetting | null> {
  const [row] = await q.select({ id: admissionOverrides.id, state: admissionOverrides.state, reason: admissionOverrides.reason, setAt: admissionOverrides.setAt,
    expiresAt: admissionOverrides.expiresAt, setBy: sql<string>`COALESCE(NULLIF(${users.name}, ''), ${users.email})`, clientId: admissionOverrides.clientId,
    clientName: clients.name, lapsed: sql<boolean>`${admissionOverrides.expiresAt} IS NOT NULL AND ${admissionOverrides.expiresAt} <= clock_timestamp()` })
    .from(admissionOverrides).innerJoin(users, eq(users.id, admissionOverrides.setBy)).leftJoin(clients, eq(clients.id, admissionOverrides.clientId))
    .where(and(eq(admissionOverrides.tenantId, tenantId), eq(admissionOverrides.kind, "own-b2b-sales")))
    .orderBy(desc(admissionOverrides.setAt), desc(admissionOverrides.id)).limit(1);
  return row ? { id: row.id, state: row.state === "on" && row.lapsed ? "expired" : row.state as "on" | "off", reason: row.reason, setBy: row.setBy,
    setAt: new Date(row.setAt).toISOString(), expiresAt: row.expiresAt ? new Date(row.expiresAt).toISOString() : null,
    clientId: row.clientId, clientName: row.clientName ?? null } : null;
}

export async function readCalling(tenantId: string, q: DbOrTx = db, server: OutboundServer | null = null) {
  const settings = await readCallingSettings(q, tenantId);
  const bounds = await readProfileBounds(q);
  const lines = await q.select({ id: numbers.id, label: numbers.label, e164: numbers.e164, clientId: numbers.clientId }).from(numbers)
    .where(and(eq(numbers.tenantId, tenantId), eq(numbers.driver, driverConfig().id))).orderBy(numbers.createdAt, numbers.id);
  const [stale] = settings.defaultNumberId && !lines.some(l => l.id === settings.defaultNumberId)
    ? await q.select().from(numbers).where(and(eq(numbers.tenantId, tenantId), eq(numbers.id, settings.defaultNumberId))) : [];
  const replacement = stale && lines.find(l => l.clientId === stale.clientId);
  const own = await ownSalesSetting(q, tenantId);
  const tenantClients = await q.select({ id: clients.id, name: clients.name }).from(clients).where(eq(clients.tenantId, tenantId)).orderBy(clients.name);
  const budget = await callingBudget(q, tenantId, tenantClients, settings, bounds);
  return {
    settings,
    fallbackIssue: stale ? { label: stale.label, number: displayCallerNumber(stale.e164), driver: stale.driver,
      replacementId: replacement?.id ?? null } : null,
    lines: lines.map(l => ({ id: l.id, label: l.label, number: displayCallerNumber(l.e164) })),
    clients: tenantClients,
    salesWindow: { profile: SA_SALES_PROFILE.id, timeZone: SA_SALES_PROFILE.timeZone, weekly: SA_SALES_PROFILE.weekly, lastCallMinutes: SA_SALES_PROFILE.lastCallMinutes,
      holidays: await holidayPreview(q, SA_SALES_PROFILE.holidaySet, SA_SALES_PROFILE.holidayRule, SA_SALES_PROFILE.timeZone),
      // Sales stop on 1 January of a year with no holidays loaded, so the page says so ahead of time.
      nextYear: await nextYearHolidays(q) },
    ownSales: { allowed: ownSalesAllowed(), setting: own },
    budget,
    limits: await clientLimits(q, tenantId, tenantClients),
    status: await outboundStatus(q, tenantId, server, settings, budget, bounds),
    driver: driverConfig().id,
    providerCountries: driverConfig().id === "telnyx" ? [...bounds.countries] : null,
    providerProfile: driverConfig().id === "telnyx" ? { bounds, defaults: DEFAULT_TELNYX_OUTBOUND_PROFILE, ranges: PROFILE_BOUND_RANGES } : null,
    outcomeSets: (await listOutcomeSets(tenantId)).filter(s => s.direction === "outbound" && !s.archived).map(s => ({ id: s.id, name: s.name, outcomes: s.outcomes })),
    countryChoices: getCountries() as string[],
  };
}

export interface ClientLimitsView extends OutboundLimits { clientId: string; name: string; set: boolean; agentsSignedIn: number }
async function clientLimits(q: DbOrTx, tenantId: string, tenantClients: { id: string; name: string }[]):
  Promise<{ defaults: OutboundLimits; clients: ClientLimitsView[] }> {
  const clients = await Promise.all(tenantClients.map(async c => {
    const [set, now] = await Promise.all([readLimits(q, c.id), effectiveLimits(q, tenantId, c.id)]);
    return { clientId: c.id, name: c.name, liveCalls: set.liveCalls, dialsPerDay: set.dialsPerDay, budgetUsdPerDay: set.budgetUsdPerDay, set: set.set,
      agentsSignedIn: now.agentsSignedIn };
  }));
  return { defaults: DEFAULT_OUTBOUND_LIMITS, clients };
}

const num = () => z.number({ invalid_type_error: "Enter a number.", required_error: "Enter a number." });
const bounded = (n: z.ZodNumber, r: { min: number; max: number }) =>
  n.min(r.min, `At least ${r.min.toLocaleString("en-GB")}.`).max(r.max, `At most ${r.max.toLocaleString("en-GB")}.`);
const whole = (r: { min: number; max: number }) => bounded(num().int("A whole number."), r);
export const limitsPost = z.object({
  clientId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/),
  /** null: as many as agents are signed in. */
  liveCalls: whole(LIMIT_RANGES.liveCalls).nullable(),
  dialsPerDay: whole(LIMIT_RANGES.dialsPerDay),
  budgetUsdPerDay: bounded(num(), LIMIT_RANGES.budgetUsdPerDay).multipleOf(0.01, "Dollars and cents only."),
}).strict();
export type LimitsChange = { status: "ok"; limits: ClientLimitsView } | { status: "not_found" };
/**
 * The admission reads them at every dial, join and fence. The ledger's client rows are the cap, so they are written here in the
 * same transaction.
 */
export async function setLimits(actor: { userId: string; req: Request }, tenantId: string, input: z.infer<typeof limitsPost>): Promise<LimitsChange> {
  return db.transaction(async tx => {
    const [client] = await tx.select({ id: clients.id, name: clients.name }).from(clients).where(and(eq(clients.id, input.clientId), eq(clients.tenantId, tenantId)));
    if (!client) return { status: "not_found" } as const;
    const before = await readLimits(tx, client.id);
    await tx.execute(sql`INSERT INTO outbound_limits (client_id, tenant_id, live_calls, dials_per_day, budget_usd_per_day, updated_by)
      VALUES (${client.id}, ${tenantId}, ${input.liveCalls}, ${input.dialsPerDay}, ${input.budgetUsdPerDay}, ${actor.userId})
      ON CONFLICT (client_id) DO UPDATE SET live_calls = EXCLUDED.live_calls, dials_per_day = EXCLUDED.dials_per_day,
        budget_usd_per_day = EXCLUDED.budget_usd_per_day, updated_by = EXCLUDED.updated_by, updated_at = clock_timestamp()`);
    const { clientCaps } = await import("@/lib/executor/reservations");
    // The ledger's caps are its rows: written here, as the limits now say.
    for (const [k, cap] of await clientCaps(tx, { tenantId, clientId: client.id })) {
      const [cls, key] = k.split("|");
      await tx.execute(sql`INSERT INTO reservation_scopes (class, scope_key, cap) VALUES (${cls}, ${key}, ${cap})
        ON CONFLICT (class, scope_key) DO UPDATE SET cap = EXCLUDED.cap`);
    }
    const after = { liveCalls: input.liveCalls, dialsPerDay: input.dialsPerDay, budgetUsdPerDay: input.budgetUsdPerDay };
    await logAccess(tx, { userId: actor.userId, action: "admin.calling.limits", subject: `client:${client.id}`, req: actor.req,
      detail: { before: { liveCalls: before.liveCalls, dialsPerDay: before.dialsPerDay, budgetUsdPerDay: before.budgetUsdPerDay, set: before.set }, after } });
    const now = await effectiveLimits(tx, tenantId, client.id);
    return { status: "ok", limits: { clientId: client.id, name: client.name, ...after, set: true, agentsSignedIn: now.agentsSignedIn } } as const;
  });
}

interface BudgetExample { label: string; country: string; origin: "local" | "*"; line: string | null; lineReason: LineReason | null; usd: number | null;
  terminationUsdPerMin: number | null; rateSource: string | null; note: string | null }
const LINE_REASON_WORDS: Record<LineReason, string> = { chosen: "the line chosen", local: "a line in that country",
  cheapest: "the lowest known price from your lines", fallback: "the fallback line" };
/**
 * Unsettled-unknown: placed calls whose outcome we could not prove, kept as spent until a bill or a person says
 * otherwise.
 */
export async function callingBudget(q: DbOrTx, tenantId: string, tenantClients: { id: string; name: string }[], settings?: CallingSettings,
  profileBounds?: OutboundProfileBounds) {
  const calling = settings ?? await readCallingSettings(q, tenantId);
  const bounds = profileBounds ?? await readProfileBounds(q);
  const scopes = await capReport(q, tenantId);
  const named = (s: ScopeUse) => {
    const [kind, id] = [s.scopeKey.split(":")[0], s.scopeKey.slice(s.scopeKey.indexOf(":") + 1)];
    return { ...s, kind, label: kind === "client" ? tenantClients.find(c => c.id === id)?.name ?? id : kind === "account" ? "Phone provider account" : kind === "profile" ? "Provider profile" : "All clients" };
  };
  const driver = driverConfig().id;
  const { dialLine, outboundQuote, OUTBOUND_RING_SECONDS } = await import("@/lib/engine/outbound");
  const lineWords = (l: { label: string | null; e164: string }) => l.label ? `${l.label} (${displayCallerNumber(l.e164)})` : displayCallerNumber(l.e164);
  const examples: BudgetExample[] = [];
  const names = new Intl.DisplayNames(["en"], { type: "region" });
  for (const country of calling.countries) {
    const example = getExampleNumber(country as never, mobileExamples as never);
    if (!example) continue;
    // The dial's own choice (`dialLine`), so the figure is what such a call sets aside.
    const line = (await dialLine(q, tenantId, null, example.number)) ?? null;
    const origin = originOf(line ? countryOf(line.e164) : null, country);
    const label = `A mobile in ${names.of(country) ?? country}${line ? `, from ${lineWords(line)}, ${LINE_REASON_WORDS[line.reason]}` : ""}`;
    const at = { label, country, origin, line: line?.id ?? null, lineReason: line?.reason ?? null };
    // Twilio (no ceiling on an unpriced destination): no price yet is no figure, never a guess.
    if (!unratedIsBounded(driver) && !(await terminationRated(q, driver, country))) {
      examples.push({ ...at, usd: null, terminationUsdPerMin: null, rateSource: null, note: null });
      continue;
    }
    const quote = await outboundQuote(q, { country, kind: "mobile" }, origin, OUTBOUND_RING_SECONDS, calling.maxCallMinutes * 60,
      { to: example.number, from: line?.e164 ?? null });
    const t = quote.lines.find(l => l.charge === "termination")!;
    examples.push({ ...at, usd: quote.usd, terminationUsdPerMin: t.usdPerMin, rateSource: t.source, note: t.note ?? null });
  }
  const account = scopes.find(s => s.class === "spend" && s.scopeKey === providerScopes().account);
  return { scopes: scopes.map(named).filter(s => s.kind !== "tenant"), examples, longestCallMinutes: calling.maxCallMinutes, driver,
    providerCap: { usdPerDay: account?.cap ?? providerDailyLimitUsd(driver, bounds), default: providerDailyLimitUsd(driver, bounds), range: PROVIDER_CAP_RANGE,
      // Telnyx: the outbound profile Cape sets up stops at its own daily limit too (set below, put on Telnyx by Settings →
      // Provider), whatever this cap says.
      ...(driver === "telnyx" ? { profileDailyLimitUsd: bounds.dailySpendLimitUsd } : {}) },
    callLength: { minutes: calling.maxCallMinutes, ...CALL_LENGTH } };
}

export const providerCapPost = z.object({
  usdPerDay: bounded(num(), PROVIDER_CAP_RANGE).multipleOf(0.01, "Dollars and cents only."),
}).strict();
/**
 * What every client and outside transfer on this install may spend together in a UTC day. The ledger's `account` row is the cap. It
 * is the install's, whichever tenant's admin sets it: one instance has one provider account.
 */
export async function setProviderCap(actor: { userId: string; req: Request }, input: z.infer<typeof providerCapPost>): Promise<{ usdPerDay: number }> {
  const key = providerScopes().account;
  return db.transaction(async tx => {
    const [before] = await tx.execute<{ cap: number | null }>(sql`SELECT cap::float8 AS cap FROM reservation_scopes WHERE class = 'spend' AND scope_key = ${key} FOR UPDATE`);
    await tx.execute(sql`INSERT INTO reservation_scopes (class, scope_key, cap) VALUES ('spend', ${key}, ${input.usdPerDay})
      ON CONFLICT (class, scope_key) DO UPDATE SET cap = EXCLUDED.cap`);
    await logAccess(tx, { userId: actor.userId, action: "admin.calling.provider_cap", subject: key, req: actor.req,
      detail: { before: before ? (before.cap === null ? null : Number(before.cap)) : providerDailyLimitUsd(driverConfig().id, await readProfileBounds(tx)), after: input.usdPerDay,
        defaulted: !before } });
    return { usdPerDay: input.usdPerDay };
  });
}

const isoCountry = z.string().refine(c => (getCountries() as string[]).includes(c), "That isn’t a country code we know (two letters, like ZA or GB).");
const R = PROFILE_BOUND_RANGES;
export const profileBoundsPost = z.object({
  countries: z.array(isoCountry).min(R.countries.min, "Choose at least one country.").max(R.countries.max, `At most ${R.countries.max} countries.`)
    .describe("The countries the Telnyx outbound profile carries (ISO codes like ZA, GB): Telnyx refuses a call anywhere else."),
  concurrentCalls: whole(R.concurrentCalls).describe("Outbound calls at once on the profile, all clients together."),
  dailySpendLimitUsd: bounded(num(), R.dailySpendLimitUsd).multipleOf(0.01, "Dollars and cents only.").describe("What the profile may spend in a day before Telnyx refuses new calls, in USD."),
  maxDestinationRate: bounded(num(), R.maxDestinationRate).multipleOf(0.0001, "At most four decimal places.")
    .describe("The dearest destination the profile may call, in USD a minute; also what is set aside for a destination it has no price for."),
}).strict();
/**
 * The install's, whichever tenant's admin sets them. Written with the ledger's profile row, so Cape's own count of calls at once
 * moves with the profile's. The profile at Telnyx keeps the old bounds until Settings → Provider repairs it.
 */
export async function setProfileBounds(actor: { userId: string; req: Request }, input: z.infer<typeof profileBoundsPost>): Promise<{ bounds: OutboundProfileBounds }> {
  const bounds: OutboundProfileBounds = { countries: [...new Set(input.countries)], concurrentCalls: input.concurrentCalls,
    dailySpendLimitUsd: input.dailySpendLimitUsd, maxDestinationRate: input.maxDestinationRate };
  return db.transaction(async tx => {
    await tx.execute(sql`INSERT INTO instance_settings (id) VALUES ('default') ON CONFLICT (id) DO NOTHING`);
    const [row] = await tx.execute<{ stored: unknown }>(sql`SELECT telnyx_profile AS stored FROM instance_settings WHERE id = 'default' FOR UPDATE`);
    const before = row?.stored ? await readProfileBounds(tx) : null;
    await tx.execute(sql`UPDATE instance_settings SET telnyx_profile = ${JSON.stringify(bounds)}::jsonb, updated_at = clock_timestamp() WHERE id = 'default'`);
    if (driverConfig().id === "telnyx") await tx.execute(sql`INSERT INTO reservation_scopes (class, scope_key, cap)
      VALUES ('leg-concurrency', ${providerScopes().profile}, ${bounds.concurrentCalls}) ON CONFLICT (class, scope_key) DO UPDATE SET cap = EXCLUDED.cap`);
    await logAccess(tx, { userId: actor.userId, action: "admin.calling.provider_profile", subject: "provider:profile", req: actor.req,
      detail: { before, after: bounds, defaulted: !before } });
    return { bounds };
  });
}

/** Null when the engine isn't answering; `countries` is absent where the driver has none to read. */
export interface OutboundServer { on: boolean; placesOutbound: boolean; ownB2bSales: boolean; providerUnconfigured?: boolean;
  countries?: Record<string, CountryPermission> }
const OUTBOUND_ENV_LINE = "CAPE_OUTBOUND=on";

/**
 * The server's switch is the engine's answer, never this process's guess. A country the provider blocks keeps the
 * install from being `ready`; one Cape couldn't check is said as that and doesn't.
 */
export async function outboundStatus(q: DbOrTx, tenantId: string, server: OutboundServer | null, settings?: CallingSettings,
  budgetRead?: Awaited<ReturnType<typeof callingBudget>>, profileBounds?: OutboundProfileBounds) {
  const calling = settings ?? await readCallingSettings(q, tenantId);
  const bounds = profileBounds ?? await readProfileBounds(q);
  const [cal] = await q.execute<{ weekly: unknown[] }>(sql`SELECT weekly FROM calendars WHERE tenant_id = ${tenantId} LIMIT 1`);
  const hours = !cal ? "unset" as const : Array.isArray(cal.weekly) && cal.weekly.length ? "set" as const : "never-open" as const;
  const [lineCount] = await q.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM numbers WHERE tenant_id = ${tenantId} AND driver = ${driverConfig().id}`);
  const budget = budgetRead ?? await callingBudget(q, tenantId,
    await q.select({ id: clients.id, name: clients.name }).from(clients).where(eq(clients.tenantId, tenantId)).orderBy(clients.name), calling, bounds);
  const clientCaps = budget.scopes.filter(s => s.class === "spend" && s.kind === "client" && s.cap !== null).map(s => ({ name: s.label, usd: s.cap! }));
  const accountCap = budget.providerCap.usdPerDay;
  // With the daily budget off Cape refuses no call for what it sets aside, so no cap can stop a typical call.
  const caps = !calling.dailyBudget ? [] : [{ name: "Cape account cap", usd: accountCap }, ...clientCaps,
    ...(driverConfig().id === "telnyx" ? [{ name: "Telnyx daily limit", usd: bounds.dailySpendLimitUsd }] : [])];
  const smallest = Math.min(...caps.map(c => c.usd));
  const priced = budget.examples.filter(e => e.usd !== null);
  const tooDear = priced.filter(e => e.usd! > smallest).map(e => e.country);
  const unpriced = [...new Set(budget.examples.filter(e => e.usd === null).map(e => e.country))];
  const own = ownSalesAllowed() ? await ownSalesSetting(q, tenantId) : null;
  const purposeTeams = (Object.keys(calling.purposes) as Team[]).filter(t => calling.purposes[t].length > 0);
  const [saved] = await q.execute(sql`SELECT 1 FROM outbound_settings WHERE tenant_id = ${tenantId}`);
  const layers = {
    server: { ok: server ? server.on && !server.providerUnconfigured : null, on: server?.on ?? null, configured: !!env().CAPE_OUTBOUND,
      providerUnconfigured: !!server?.providerUnconfigured, envLine: OUTBOUND_ENV_LINE },
    line: { ok: server ? server.placesOutbound : null, lines: Number(lineCount.n) },
    destinations: { ok: calling.countries.length > 0, countries: calling.countries, specialRateNumbers: calling.specialRateNumbers },
    purposes: { ok: purposeTeams.length > 0, purposes: calling.purposes },
    hours: { ok: hours === "set" || calling.anyNumber, state: hours, anyNumber: calling.anyNumber },
    budget: { ok: tooDear.length === 0 && unpriced.length === 0, smallestCapUsd: Number.isFinite(smallest) ? smallest : null, tooDear, unpriced,
      maxCallMinutes: calling.maxCallMinutes, dearestTypicalUsd: priced.length ? Math.max(...priced.map(e => e.usd!)) : null, on: calling.dailyBudget },
    ownSales: { allowed: ownSalesAllowed(), on: own?.state === "on", clientName: own?.state === "on" ? own.clientName : null },
    provider: providerCountries(driverConfig().id, calling.countries, server ? server.countries : null, bounds.countries),
  };
  const [stale] = calling.defaultNumberId ? await q.select({ id: numbers.id }).from(numbers).where(and(eq(numbers.tenantId, tenantId),
    eq(numbers.id, calling.defaultNumberId), sql`${numbers.driver} <> ${driverConfig().id}`)) : [];
  const ready = !stale && [layers.server.ok, layers.line.ok, layers.line.lines > 0, layers.destinations.ok, layers.purposes.ok, layers.hours.ok, layers.budget.ok]
    .every(ok => ok === true) && layers.provider.ok !== false;
  return { ready, ...layers, ...(stale && { staleFallback: true }), home: { country: calling.homeCountry, chosen: !!saved } };
}

async function nextYearHolidays(q: DbOrTx): Promise<{ year: number; loaded: boolean }> {
  const [row] = await q.execute<{ year: number; loaded: boolean }>(sql`SELECT y.year::int AS year, EXISTS (SELECT 1 FROM public_holidays
      WHERE holiday_set = ${SA_SALES_PROFILE.holidaySet} AND date >= make_date(y.year::int, 1, 1) AND date < make_date(y.year::int + 1, 1, 1)) AS loaded
    FROM (SELECT extract(year FROM clock_timestamp() AT TIME ZONE ${SA_SALES_PROFILE.timeZone}) + 1 AS year) y`);
  return { year: Number(row.year), loaded: row.loaded };
}

const country = z.string().refine(c => (getCountries() as string[]).includes(c), "unknown_country");
const purposeList = z.array(z.enum(DIAL_PURPOSES)).max(DIAL_PURPOSES.length).transform(list => DIAL_PURPOSES.filter(p => list.includes(p)));
export const callingPut = z.object({
  countries: z.array(country).min(1, "at_least_one_country").max(20).optional(),
  defaultNumberId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/).nullable().optional(),
  purposes: z.object({ agent: purposeList, lead: purposeList }).strict().optional(),
  maxCallMinutes: whole(CALL_LENGTH).optional(),
  specialRateNumbers: z.boolean().optional(),
  outcomeSetId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/).nullable().optional()
    .describe("The outcome set (ocs_…, from list_outcome_sets) a call dialled outside a campaign takes at wrap-up; null for the built-in outbound set."),
  homeCountry: country.optional()
    .describe("The home country (ISO code like ZA or GB): a number typed without a country code is read as one of its numbers, and sales calls may go only to its numbers."),
  anyNumber: z.boolean().optional()
    .describe("Agents can call any number: true (the default) lets a call an agent makes herself, other than a sales call, go to any number at any time with no reason asked; false asks for a reason and checks it (a recent call in, or a known customer) and keeps every call inside the opening hours."),
  dailyBudget: z.boolean().optional()
    .describe("Daily budget: true (the default) refuses a call that does not fit a client's daily budget or the limit for all calls together; false never refuses a call for what today's calls cost (the amounts stay saved, spend is still counted). Calls a day and calls at once still apply."),
}).strict();

export type CallingChange = { status: "ok"; settings: CallingSettings } | { status: "no_line" } | { status: "no_set" };
export async function updateCalling(actor: { userId: string; req: Request }, tenantId: string, patch: z.infer<typeof callingPut>): Promise<CallingChange> {
  return db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`outbound_settings:${tenantId}`}))`);
    const before = await readCallingSettings(tx, tenantId);
    const next: CallingSettings = { countries: patch.countries ? [...new Set(patch.countries)] : before.countries,
      defaultNumberId: patch.defaultNumberId !== undefined ? patch.defaultNumberId : before.defaultNumberId, purposes: patch.purposes ?? before.purposes,
      maxCallMinutes: patch.maxCallMinutes ?? before.maxCallMinutes, specialRateNumbers: patch.specialRateNumbers ?? before.specialRateNumbers,
      outcomeSetId: patch.outcomeSetId !== undefined ? patch.outcomeSetId : before.outcomeSetId, homeCountry: patch.homeCountry ?? before.homeCountry,
      anyNumber: patch.anyNumber ?? before.anyNumber, dailyBudget: patch.dailyBudget ?? before.dailyBudget };
    if (next.defaultNumberId && next.defaultNumberId !== before.defaultNumberId) {
      const [line] = await tx.select({ id: numbers.id }).from(numbers).where(and(eq(numbers.id, next.defaultNumberId), eq(numbers.tenantId, tenantId),
        eq(numbers.driver, driverConfig().id)));
      if (!line) return { status: "no_line" } as const;
    }
    // An outbound set of this tenant's, or a built-in, and not archived: what a campaign may take.
    if (next.outcomeSetId && next.outcomeSetId !== before.outcomeSetId && !(await usableOutboundSet(tx, tenantId, next.outcomeSetId))) return { status: "no_set" } as const;
    const values = { countries: next.countries, defaultNumberId: next.defaultNumberId, purposes: next.purposes, maxCallMinutes: next.maxCallMinutes,
      specialRateNumbers: next.specialRateNumbers, outcomeSetId: next.outcomeSetId, homeCountry: next.homeCountry, anyNumber: next.anyNumber, dailyBudget: next.dailyBudget, updatedBy: actor.userId, updatedAt: sql`clock_timestamp()` };
    await tx.insert(outboundSettings).values({ tenantId, ...values }).onConflictDoUpdate({ target: outboundSettings.tenantId, set: values });
    await logAccess(tx, { userId: actor.userId, action: "admin.calling.update", subject: `tenant:${tenantId}`, req: actor.req, detail: { before, after: next } });
    return { status: "ok", settings: next } as const;
  });
}

export const ownSalesPost = z.object({ state: z.enum(["on", "off"]), reason: z.string().trim().min(1, "reason_required").max(300),
  clientId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/).optional() }).strict();
export type OwnSalesChange = { status: "ok"; setting: OwnSalesSetting } | { status: "not_allowed" } | { status: "client_required" }
  | { status: "unchanged"; setting: OwnSalesSetting | null };
/**
 * Refused on an instance that does not allow it. The engine reads the latest row at every evaluation, so "off" refuses even a call
 * already decided at its fence.
 */
export async function setOwnSales(actor: { userId: string; req: Request }, tenantId: string, input: z.infer<typeof ownSalesPost>): Promise<OwnSalesChange> {
  if (input.state === "on" && !ownSalesAllowed()) return { status: "not_allowed" };
  return db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`admission_overrides:${tenantId}`}))`);
    // "on" names the one client it covers, and it must be this tenant's.
    const [client] = input.state === "on" && input.clientId ? await tx.select({ id: clients.id }).from(clients)
      .where(and(eq(clients.id, input.clientId), eq(clients.tenantId, tenantId))) : [];
    if (input.state === "on" && !client) return { status: "client_required" } as const;
    const current = await ownSalesSetting(tx, tenantId);
    if ((current?.state ?? "off") === input.state && (input.state === "off" || current?.clientId === client?.id)) return { status: "unchanged", setting: current } as const;
    const id = newId("aov");
    await tx.insert(admissionOverrides).values({ id, tenantId, kind: "own-b2b-sales", state: input.state, reason: input.reason, setBy: actor.userId,
      clientId: input.state === "on" ? client!.id : null });
    await logAccess(tx, { userId: actor.userId, action: "admin.calling.own_sales", subject: `override:${id}`, req: actor.req,
      detail: { state: input.state, reason: input.reason, allowed: ownSalesAllowed(), clientId: input.state === "on" ? client!.id : null } });
    return { status: "ok", setting: (await ownSalesSetting(tx, tenantId))! } as const;
  });
}

export interface ConsentEntry {
  id: string; number: string; client: string; kind: "consent" | "existing-customer"; outcome: "given" | "refused"; source: "on-call" | "admin";
  interactionId: string | null; recordingId: string | null; offsetMs: number | null; reference: string | null; recordedBy: string; recordedAt: string;
}
export async function listConsent(tenantId: string, q: DbOrTx = db, id?: string): Promise<ConsentEntry[]> {
  const rows = await q.select({ r: consentRecords, client: clients.name, by: sql<string>`COALESCE(NULLIF(${users.name}, ''), ${users.email})` })
    .from(consentRecords).innerJoin(clients, eq(clients.id, consentRecords.clientId)).innerJoin(users, eq(users.id, consentRecords.recordedBy))
    .where(and(eq(consentRecords.tenantId, tenantId), ...(id ? [eq(consentRecords.id, id)] : []))).orderBy(desc(consentRecords.recordedAt), desc(consentRecords.id)).limit(500);
  return rows.map(({ r, client, by }) => ({ id: r.id, number: displayCallerNumber(r.e164), client, kind: r.kind as ConsentEntry["kind"], outcome: r.outcome as ConsentEntry["outcome"],
    source: r.source as ConsentEntry["source"], interactionId: r.interactionId, recordingId: r.recordingId, offsetMs: r.offsetMs, reference: r.reference,
    recordedBy: by, recordedAt: new Date(r.recordedAt).toISOString() }));
}

export const customerPost = z.object({ number: z.string().trim().min(1).max(40), reference: z.string().trim().min(1, "reference_required").max(200),
  clientId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/).optional() }).strict();
export type CustomerResult = { status: "ok"; entry: ConsentEntry } | { status: "invalid_number" } | { status: "client_required" };
export async function addExistingCustomer(actor: { userId: string; req: Request }, tenantId: string, input: z.infer<typeof customerPost>): Promise<CustomerResult> {
  const n = normaliseDialled(input.number, await homeCountryOf(db, tenantId));
  if (!n.ok) return { status: "invalid_number" };
  return db.transaction(async tx => {
    const owned = await tx.select({ id: clients.id }).from(clients).where(eq(clients.tenantId, tenantId));
    const clientId = input.clientId ? owned.find(c => c.id === input.clientId)?.id : owned.length === 1 ? owned[0].id : undefined;
    if (!clientId) return { status: "client_required" } as const;
    const id = newId("cns");
    await tx.insert(consentRecords).values({ id, tenantId, clientId, e164: n.e164, kind: "existing-customer", outcome: "given", source: "admin",
      reference: input.reference, recordedBy: actor.userId });
    await logAccess(tx, { userId: actor.userId, action: "admin.consent.add", subject: `consent:${id}`, req: actor.req,
      detail: { e164: n.e164, kind: "existing-customer", clientId, reference: input.reference } });
    const [entry] = await listConsent(tenantId, tx, id);
    return { status: "ok", entry } as const;
  });
}
