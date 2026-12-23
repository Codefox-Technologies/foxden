import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { stable } from "@/lib/campaigns/fingerprint";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import {
  adAccounts,
  adConnections,
  adConversionDestinations,
  adConversionSends,
  adConversions,
  forms,
  users,
  type AdAccountPlatform,
  type AdsRule,
  type ConversionAsk,
  type ConversionSource,
  type ConversionState,
  type ConversionTarget,
  type ConversionValueRule,
  type ReleasedConversion,
} from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import type { Via } from "@/lib/outward/hold";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import { adsReach } from "./permission";
import { CONVERSIONS, LIMITS, PLATFORM_ORDER } from "./platforms/limits";
import { ZERNIO_WORDS } from "./platforms/zernio";
import { currentQuestion } from "./question";
import { startRightOf } from "./release";
import { ASK_WAITS, CONVERSION_ASKS_FOR, CONVERSION_REFUSE } from "./words";

/**
 * Starting a conversion, its new rules, its resume and its past events are a person's on the page; through any tool,
 * and for a member, an ask, whatever the hold switch says. Every release carries the fingerprint of what was looked
 * at and keeps a copy of what was released: a send reads that copy. Pausing is anyone's, never held. A lead
 * conversion cannot be made yet, and says so.
 */

export const CHANGED_SINCE_LOOKED = "This conversion changed since you looked at it. Look again before you start it.";
/** The longest any platform takes. */
export const PAST_DAYS = 90;
const DAY_MS = 86_400_000;

export interface ConversionDestinationView {
  accountId: string;
  platform: AdAccountPlatform;
  name: string;
  practice: boolean;
  target: ConversionTarget;
  targetName: string;
  removed: boolean;
  released: boolean;
}

export interface ConversionView {
  id: string;
  name: string;
  source: ConversionSource;
  sourceWords: string;
  forms: Array<{ id: string; name: string }>;
  value: { rule: ConversionValueRule; minor: number | null; currency: string | null; words: string };
  state: ConversionState;
  fingerprint: string | null;
  differsFromReleased: boolean;
  destinations: ConversionDestinationView[];
  releasedBy: string | null;
  releasedAt: Date | null;
  startedFrom: Date | null;
  pastFrom: Date | null;
  ask: { for: ConversionAsk; by: string | null; byId: string | null; agent: boolean; at: Date; note: string | null; count: number | null; fingerprint: string | null } | null;
  sentBack: { reason: string; by: string | null; at: Date | null } | null;
  createdBy: string | null;
  createdAt: Date;
}

export async function releasableConversion(dbx: DbOrTx, c: { source: ConversionSource; forms: readonly string[]; valueRule: ConversionValueRule; minor: number | null; currency: string | null; destinations: ReadonlyArray<{ accountId: string; target: ConversionTarget }> }): Promise<ReleasedConversion> {
  const [reach, question] = await Promise.all([adsReach(dbx, "conversions"), currentQuestion(dbx)]);
  return {
    source: c.source,
    forms: [...c.forms].sort(),
    value: { rule: c.valueRule, minor: c.valueRule === "fixed" ? c.minor : null, currency: c.valueRule === "fixed" ? c.currency : null },
    destinations: [...c.destinations].map((d) => ({ accountId: d.accountId, target: { id: d.target.id, eventName: d.target.eventName } })).sort((x, y) => x.accountId.localeCompare(y.accountId)),
    rule: reach.rule as AdsRule,
    namedOnly: reach.namedOnly,
    leaveOutEea: reach.leaveOutEea,
    questionVersion: question.version,
  };
}
export const conversionFingerprint = (r: ReleasedConversion): string => createHash("sha256").update(stable(r)).digest("hex").slice(0, 32);

const money = (minor: number | null, currency: string | null) => (minor === null || !currency ? "" : `${(minor / 100).toLocaleString("en-GB", { minimumFractionDigits: minor % 100 ? 2 : 0, maximumFractionDigits: 2 })} ${currency}`);

function valueWords(rule: ConversionValueRule, minor: number | null, currency: string | null): string {
  if (rule === "deal") return "The deal's value, in its own currency";
  if (rule === "fixed") return `${money(minor, currency)} each`;
  return "No value";
}

export async function getConversion(dbx: DbOrTx, id: string): Promise<ConversionView | null> {
  const [row] = await dbx.select().from(adConversions).where(eq(adConversions.id, id)).limit(1);
  if (!row || row.state === "archived") return null;
  const dests = await dbx
    .select({ d: adConversionDestinations, a: adAccounts, c: adConnections })
    .from(adConversionDestinations)
    .innerJoin(adAccounts, eq(adAccounts.id, adConversionDestinations.accountId))
    .innerJoin(adConnections, eq(adConnections.id, adAccounts.connectionId))
    .where(eq(adConversionDestinations.conversionId, id))
    .orderBy(asc(adAccounts.name));
  const formIds = row.sourceFilter.forms ?? [];
  const formRows = formIds.length ? await dbx.select({ id: forms.id, name: forms.name }).from(forms).where(inArray(forms.id, formIds)) : [];
  const people = [row.releasedBy, row.askedBy, row.sentBackBy, row.createdBy].filter((x): x is string => !!x);
  const names = new Map(people.length ? (await dbx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, people))).map((u) => [u.id, u.name]) : []);
  const live = dests.filter((d) => !d.d.removedAt);
  const copy = await releasableConversion(dbx, { source: row.source, forms: formIds, valueRule: row.valueRule, minor: row.fixedValueMinor, currency: row.fixedCurrency, destinations: live.map((d) => ({ accountId: d.d.accountId, target: d.d.target })) });
  const fingerprint = conversionFingerprint(copy);
  const releasedIds = new Set(row.released?.destinations.map((d) => d.accountId) ?? []);
  return {
    id: row.id,
    name: row.name,
    source: row.source,
    sourceWords: sourceWords(row.source, formRows.map((f) => f.name)),
    forms: formRows,
    value: { rule: row.valueRule, minor: row.fixedValueMinor, currency: row.fixedCurrency, words: valueWords(row.valueRule, row.fixedValueMinor, row.fixedCurrency) },
    state: row.state,
    fingerprint,
    differsFromReleased: row.releasedFingerprint !== null && row.releasedFingerprint !== fingerprint,
    destinations: dests
      .map((d) => ({ accountId: d.d.accountId, platform: d.a.platform, name: d.a.name, practice: d.c.platform === "practice", target: d.d.target, targetName: d.d.targetName, removed: d.d.removedAt !== null, released: releasedIds.has(d.d.accountId) }))
      .sort((x, y) => PLATFORM_ORDER.indexOf(x.platform) - PLATFORM_ORDER.indexOf(y.platform) || x.name.localeCompare(y.name)),
    releasedBy: row.releasedBy ? (names.get(row.releasedBy) ?? null) : null,
    releasedAt: row.releasedAt,
    startedFrom: row.startedFrom,
    pastFrom: row.pastFrom,
    ask: row.askedAt && row.askedWhat ? { for: row.askedWhat, by: row.askedBy ? (names.get(row.askedBy) ?? null) : null, byId: row.askedBy, agent: row.askedByAgent, at: row.askedAt, note: row.askNote, count: row.askCount, fingerprint: row.askedFingerprint } : null,
    sentBack: row.sentBackReason ? { reason: row.sentBackReason, by: row.sentBackBy ? (names.get(row.sentBackBy) ?? null) : null, at: row.sentBackAt } : null,
    createdBy: row.createdBy ? (names.get(row.createdBy) ?? null) : null,
    createdAt: row.createdAt,
  };
}

export function sourceWords(source: ConversionSource, formNames: readonly string[]): string {
  if (source === "deal_won") return "Deals won in Fennec";
  if (source === "lead") return "New leads in Fennec";
  return formNames.length ? `Confirmed sign-ups on ${formNames.length === 1 ? formNames[0] : `${formNames.slice(0, -1).join(", ")} and ${formNames.at(-1)}`}` : "Confirmed sign-ups on any form";
}

export async function listConversions(dbx: DbOrTx): Promise<ConversionView[]> {
  const rows = await dbx.select({ id: adConversions.id }).from(adConversions).where(sql`${adConversions.state} <> 'archived'`).orderBy(desc(adConversions.createdAt));
  const out: ConversionView[] = [];
  for (const r of rows) {
    const v = await getConversion(dbx, r.id);
    if (v) out.push(v);
  }
  return out;
}

export async function conversionAccountChoices(dbx: DbOrTx): Promise<Array<{ id: string; platform: AdAccountPlatform; name: string; practice: boolean; unavailable: string | null }>> {
  const rows = await dbx
    .select({ a: adAccounts, c: adConnections })
    .from(adAccounts)
    .innerJoin(adConnections, eq(adConnections.id, adAccounts.connectionId))
    .where(and(sql`${adAccounts.state} <> 'removed'`, sql`'conversions' = ANY(${adAccounts.uses})`));
  return rows
    .map(({ a, c }) => ({ id: a.id, platform: a.platform, name: a.name, practice: c.platform === "practice", unavailable: c.state !== "connected" || a.state === "broken" ? "Needs reconnecting" : null }))
    .sort((x, y) => PLATFORM_ORDER.indexOf(x.platform) - PLATFORM_ORDER.indexOf(y.platform) || x.name.localeCompare(y.name));
}

export interface ConversionInput {
  name?: unknown;
  source?: unknown;
  forms?: unknown;
  valueRule?: unknown;
  /** In the currency's major units ("49.90"). */
  fixedValue?: unknown;
  currency?: unknown;
  destinations?: unknown;
}

interface Draft {
  name: string;
  source: ConversionSource;
  forms: string[];
  valueRule: ConversionValueRule;
  minor: number | null;
  currency: string | null;
  destinations: Array<{ accountId: string; target: ConversionTarget; targetName: string }>;
}

const SOURCES: readonly ConversionSource[] = ["signup", "deal_won", "lead"];
const VALUE_RULES: readonly ConversionValueRule[] = ["none", "fixed", "deal"];

async function readDraft(dbx: DbOrTx, input: ConversionInput, have: Draft | null): Promise<Refused | Draft> {
  const name = input.name === undefined ? have?.name : typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 120) return { error: CONVERSION_REFUSE.name };
  const source = (input.source === undefined ? have?.source : input.source) as ConversionSource | undefined;
  if (!source || !SOURCES.includes(source)) return { error: CONVERSION_REFUSE.source };
  if (source === "lead") return { error: CONVERSION_REFUSE.leadsWait };
  const formsIn = input.forms === undefined ? (have?.forms ?? []) : input.forms;
  if (!Array.isArray(formsIn) || formsIn.some((f) => typeof f !== "string") || formsIn.length > 50) return { error: CONVERSION_REFUSE.forms };
  const formIds = source === "signup" ? [...new Set(formsIn as string[])] : [];
  if (formIds.length) {
    const found = await dbx.select({ id: forms.id }).from(forms).where(inArray(forms.id, formIds));
    if (found.length !== formIds.length) return { error: CONVERSION_REFUSE.noForm };
  }
  const valueRule = (input.valueRule === undefined ? (have?.valueRule ?? "none") : input.valueRule) as ConversionValueRule;
  if (!VALUE_RULES.includes(valueRule)) return { error: CONVERSION_REFUSE.valueRule };
  if (valueRule === "deal" && source !== "deal_won") return { error: CONVERSION_REFUSE.dealValue };
  let minor: number | null = null;
  let currency: string | null = null;
  if (valueRule === "fixed") {
    const raw = input.fixedValue === undefined ? (have?.minor != null ? String(have.minor / 100) : "") : String(input.fixedValue ?? "");
    const parsed = /^\d{1,9}(\.\d{1,2})?$/.test(raw.trim()) ? Math.round(Number(raw.trim()) * 100) : NaN;
    currency = String(input.currency === undefined ? (have?.currency ?? "") : (input.currency ?? "")).trim().toUpperCase();
    if (!Number.isFinite(parsed) || parsed <= 0 || !/^[A-Z]{3}$/.test(currency)) return { error: CONVERSION_REFUSE.fixedValue };
    minor = parsed;
  }
  let destinations = have?.destinations ?? [];
  if (input.destinations !== undefined) {
    if (!Array.isArray(input.destinations) || input.destinations.length > 20) return { error: CONVERSION_REFUSE.destinations };
    const choices = await conversionAccountChoices(dbx);
    const next: Draft["destinations"] = [];
    for (const raw of input.destinations as Array<Record<string, unknown>>) {
      const accountId = typeof raw?.accountId === "string" ? raw.accountId : "";
      const choice = choices.find((c) => c.id === accountId);
      if (!choice) return { error: CONVERSION_REFUSE.noAccount };
      // Zernio has no place for conversions at Microsoft Advertising: a tool cannot name one the editor never offers.
      if (choice.platform === "microsoft" && !choice.practice) return { error: ZERNIO_WORDS.noMicrosoftTargets };
      const targetId = typeof raw.targetId === "string" ? raw.targetId.trim() : "";
      if (!targetId || targetId.length > 300) return { error: CONVERSION_REFUSE.target(LIMITS[choice.platform].label) };
      const eventName = choice.platform === "meta" ? (typeof raw.eventName === "string" ? raw.eventName.trim() : "") : name;
      if (choice.platform === "meta" && (!eventName || eventName.length > 100)) return { error: CONVERSION_REFUSE.metaEvent };
      const targetName = typeof raw.targetName === "string" && raw.targetName.trim() ? raw.targetName.trim().slice(0, 200) : targetId;
      if (!next.some((d) => d.accountId === accountId)) next.push({ accountId, target: { id: targetId, eventName }, targetName });
    }
    destinations = next;
  }
  return { name, source, forms: formIds, valueRule, minor, currency, destinations };
}

const draftOf = (row: typeof adConversions.$inferSelect, dests: Array<typeof adConversionDestinations.$inferSelect>): Draft => ({
  name: row.name,
  source: row.source,
  forms: row.sourceFilter.forms ?? [],
  valueRule: row.valueRule,
  minor: row.fixedValueMinor,
  currency: row.fixedCurrency,
  destinations: dests.filter((d) => !d.removedAt).map((d) => ({ accountId: d.accountId, target: d.target, targetName: d.targetName })),
});

async function writeDestinations(tx: Tx, id: string, wanted: Draft["destinations"], now: Date): Promise<void> {
  const have = await tx.select().from(adConversionDestinations).where(eq(adConversionDestinations.conversionId, id));
  for (const d of have) if (!d.removedAt && !wanted.some((w) => w.accountId === d.accountId)) await tx.update(adConversionDestinations).set({ removedAt: now }).where(and(eq(adConversionDestinations.conversionId, id), eq(adConversionDestinations.accountId, d.accountId)));
  for (const w of wanted)
    await tx
      .insert(adConversionDestinations)
      .values({ conversionId: id, accountId: w.accountId, target: w.target, targetName: w.targetName, addedAt: now })
      .onConflictDoUpdate({ target: [adConversionDestinations.conversionId, adConversionDestinations.accountId], set: { target: w.target, targetName: w.targetName, removedAt: null } });
}

export async function createConversion(db: Db, by: User, input: ConversionInput, now: Date = new Date()): Promise<Refused | ConversionView> {
  const draft = await readDraft(db, input, null);
  if ("error" in draft) return draft;
  const id = newId("acv");
  await db.transaction(async (tx) => {
    await tx.insert(adConversions).values({ id, name: draft.name, source: draft.source, sourceFilter: draft.forms.length ? { forms: draft.forms } : {}, valueRule: draft.valueRule, fixedValueMinor: draft.minor, fixedCurrency: draft.currency, createdBy: by.id, createdAt: now, updatedAt: now });
    await writeDestinations(tx, id, draft.destinations, now);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.conversion_created", targetType: "ad_conversion", targetId: id, meta: { source: draft.source, destinations: draft.destinations.length } });
  });
  return (await getConversion(db, id))!;
}

/**
 * A change to a waiting one sends it back to draft; a live one keeps sending what was released until a person
 * releases the new rules (a destination taken away narrows at once).
 */
export async function updateConversion(db: Db, by: User, id: string, input: ConversionInput, now: Date = new Date()): Promise<Refused | ConversionView> {
  const result = await db.transaction(async (tx) => {
    const [row] = await tx.select().from(adConversions).where(eq(adConversions.id, id)).for("update").limit(1);
    if (!row || row.state === "archived") return { error: CONVERSION_REFUSE.notFound };
    const dests = await tx.select().from(adConversionDestinations).where(eq(adConversionDestinations.conversionId, id));
    const have = draftOf(row, dests);
    const next = await readDraft(tx, input, have);
    if ("error" in next) return next;
    if (row.released && next.source !== row.released.source) return { error: CONVERSION_REFUSE.sourceLive };
    const back = row.state === "waiting";
    await tx
      .update(adConversions)
      .set({
        name: next.name,
        source: next.source,
        sourceFilter: next.forms.length ? { forms: next.forms } : {},
        valueRule: next.valueRule,
        fixedValueMinor: next.minor,
        fixedCurrency: next.currency,
        updatedAt: now,
        ...(back ? { state: "draft" as const, askedBy: null, askedAt: null, askNote: null, askedWhat: null, askedFingerprint: null, askedByAgent: false, askCount: null } : {}),
      })
      .where(eq(adConversions.id, id));
    await writeDestinations(tx, id, next.destinations, now);
    // A destination taken away from a live conversion stops at once (stopping is never held).
    if (row.released) {
      const keep = row.released.destinations.filter((d) => next.destinations.some((n) => n.accountId === d.accountId));
      if (keep.length !== row.released.destinations.length) {
        const released = { ...row.released, destinations: keep };
        await tx.update(adConversions).set({ released, releasedFingerprint: conversionFingerprint(released) }).where(eq(adConversions.id, id));
      }
    }
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.conversion_changed", targetType: "ad_conversion", targetId: id, meta: { sent_back_to_draft: back } });
    return { ok: true as const };
  });
  if ("error" in result) return result;
  return (await getConversion(db, id))!;
}

async function blocker(dbx: DbOrTx, v: ConversionView): Promise<string | null> {
  const dests = v.destinations.filter((d) => !d.removed);
  if (!dests.length) return CONVERSION_REFUSE.noDestination;
  const choices = await conversionAccountChoices(dbx);
  for (const d of dests) {
    const c = choices.find((x) => x.id === d.accountId);
    if (!c) return `${d.name} is no longer used for conversions: take it away, or use it again on Ad accounts.`;
    if (c.unavailable) return `${d.name} cannot take a conversion now: ${c.unavailable}`;
  }
  return null;
}

const releasedCopyOf = (v: ConversionView, row: typeof adConversions.$inferSelect, dbx: DbOrTx) =>
  releasableConversion(dbx, { source: row.source, forms: row.sourceFilter.forms ?? [], valueRule: row.valueRule, minor: row.fixedValueMinor, currency: row.fixedCurrency, destinations: v.destinations.filter((d) => !d.removed).map((d) => ({ accountId: d.accountId, target: d.target })) });

async function doRelease(tx: Tx, v: ConversionView, copy: ReleasedConversion, by: User, now: Date): Promise<void> {
  const [row] = await tx.select().from(adConversions).where(eq(adConversions.id, v.id)).limit(1);
  await tx
    .update(adConversions)
    .set({
      state: row!.state === "paused" ? "paused" : "live",
      released: copy,
      releasedFingerprint: conversionFingerprint(copy),
      releasedBy: by.id,
      releasedAt: now,
      // A first start sends what happens from now; new rules keep the start.
      startedFrom: row!.startedFrom ?? now,
      askedBy: null,
      askedAt: null,
      askNote: null,
      askedWhat: null,
      askedFingerprint: null,
      askedByAgent: false,
      askCount: null,
      sentBackReason: null,
      sentBackBy: null,
      sentBackAt: null,
      updatedAt: now,
    })
    .where(eq(adConversions.id, v.id));
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.conversion_released", targetType: "ad_conversion", targetId: v.id, meta: { destinations: copy.destinations.length } });
}

export interface ConversionStartInput {
  fingerprint?: unknown;
  note?: unknown;
  count?: unknown;
  digest?: unknown;
}

const noteOf = (n: unknown) => (typeof n === "string" ? n.trim().slice(0, 1000) || null : null);

async function ask(tx: Tx, v: ConversionView, by: User, what: ConversionAsk, fingerprint: string, note: string | null, count: number | null, now: Date): Promise<void> {
  const [row] = await tx.select({ state: adConversions.state }).from(adConversions).where(eq(adConversions.id, v.id)).limit(1);
  await tx
    .update(adConversions)
    .set({ state: what === "start" ? "waiting" : row!.state, askedBy: by.id, askedByAgent: by.kind === "agent", askedAt: now, askNote: note, askedWhat: what, askedFingerprint: fingerprint, askCount: count, sentBackReason: null, sentBackBy: null, sentBackAt: null, updatedAt: now })
    .where(eq(adConversions.id, v.id));
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.conversion_asked", targetType: "ad_conversion", targetId: v.id, meta: { for: what, by_agent: by.kind === "agent" } });
  await tellManagers(tx, { topic: "asks", tone: "accent", title: `${by.name} asks to ${CONVERSION_ASKS_FOR[what].toLowerCase()}: ${v.name}`, body: "Nothing is sent until a person releases it.", href: `/ads/conversions/${v.id}`, groupKey: `ad-conversion-ask:${v.id}` });
}

/** A person who can manage Growth on its page; anyone else, and every tool call, asks. */
export async function startConversion(db: Db, by: User, id: string, input: ConversionStartInput, via: Via, now: Date = new Date()): Promise<Refused | { released: boolean; asked: boolean; sentence: string }> {
  const v = await getConversion(db, id);
  if (!v) return { error: CONVERSION_REFUSE.notFound };
  if (v.ask) return { error: CONVERSION_REFUSE.waiting };
  const what: ConversionAsk | null = v.state === "draft" ? "start" : (v.state === "live" || v.state === "paused") && v.differsFromReleased ? "release_changes" : null;
  if (!what) return { error: v.state === "live" ? CONVERSION_REFUSE.inStep : CONVERSION_REFUSE.notDraft };
  const seen = typeof input.fingerprint === "string" && input.fingerprint ? input.fingerprint : null;
  if (seen && seen !== v.fingerprint) return { error: CHANGED_SINCE_LOOKED };
  const blocked = await blocker(db, v);
  if (blocked) return { error: blocked };
  const right = startRightOf(by, via);
  if (right === "release" && !seen) return { error: CHANGED_SINCE_LOOKED };
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(adConversions).where(eq(adConversions.id, id)).for("update").limit(1);
    const copy = await releasedCopyOf(v, row!, tx);
    if (seen && conversionFingerprint(copy) !== seen) return { error: CHANGED_SINCE_LOOKED };
    if (right === "release") {
      await doRelease(tx, v, copy, by, now);
      return { released: true, asked: false, sentence: what === "start" ? "Started: each conversion from now on is sent." : "Released: it sends by the new rules from now." };
    }
    await ask(tx, v, by, what, conversionFingerprint(copy), noteOf(input.note), null, now);
    return { released: false, asked: true, sentence: ASK_WAITS };
  });
}

/** Anyone who can use Growth, a tool too: never held. An open ask for new rules is withdrawn. */
export async function pauseConversion(db: Db, by: User, id: string, now: Date = new Date()): Promise<Refused | { paused: boolean }> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(adConversions).where(eq(adConversions.id, id)).for("update").limit(1);
    if (!row || row.state === "archived") return { error: CONVERSION_REFUSE.notFound };
    if (row.state === "paused") return { paused: false };
    if (row.state !== "live") return { error: CONVERSION_REFUSE.notLive };
    const withdraw = row.askedAt !== null && row.askedWhat !== null;
    await tx
      .update(adConversions)
      .set({ state: "paused", updatedAt: now, ...(withdraw ? { askedBy: null, askedAt: null, askNote: null, askedWhat: null, askedFingerprint: null, askedByAgent: false, askCount: null, sentBackReason: CONVERSION_REFUSE.pausedWithdrew, sentBackBy: by.id, sentBackAt: now } : {}) })
      .where(eq(adConversions.id, id));
    if (withdraw) await tellPerson(tx, row.askedBy, { topic: "answers", tone: "warning", title: `${by.name} paused ${row.name}: your ask was withdrawn`, body: CONVERSION_REFUSE.pausedWithdrew, href: `/ads/conversions/${id}`, groupKey: `ad-conversion-answer:${id}` }, by.id);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.conversion_paused", targetType: "ad_conversion", targetId: id });
    return { paused: true };
  });
}

/** A person who can manage Growth on its page; through a tool (or a member) an ask. */
export async function resumeConversion(db: Db, by: User, id: string, input: ConversionStartInput, via: Via, now: Date = new Date()): Promise<Refused | { resumed: boolean; asked: boolean; sentence: string }> {
  const v = await getConversion(db, id);
  if (!v) return { error: CONVERSION_REFUSE.notFound };
  if (v.state !== "paused") return { error: CONVERSION_REFUSE.notPaused };
  if (v.ask) return { error: CONVERSION_REFUSE.waiting };
  return db.transaction(async (tx) => {
    if (startRightOf(by, via) === "release") {
      await tx.update(adConversions).set({ state: "live", updatedAt: now }).where(eq(adConversions.id, id));
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.conversion_resumed", targetType: "ad_conversion", targetId: id });
      return { resumed: true, asked: false, sentence: "Resumed: what is due is sent now." };
    }
    await ask(tx, v, by, "resume", v.fingerprint ?? "", noteOf(input.note), null, now);
    return { resumed: false, asked: true, sentence: ASK_WAITS };
  });
}

/** Google takes 90 days after the click, LinkedIn and Microsoft 90 days, Meta 7. */
export async function pastEvents(dbx: DbOrTx, v: ConversionView, now: Date): Promise<{ count: number; byPlatform: Partial<Record<AdAccountPlatform, number>>; keys: Array<{ eventId: string; accountId: string }>; digest: string }> {
  const byPlatform: Partial<Record<AdAccountPlatform, number>> = {};
  const keys: Array<{ eventId: string; accountId: string }> = [];
  if (v.startedFrom) {
    for (const d of v.destinations.filter((x) => !x.removed && x.released)) {
      const oldest = new Date(now.getTime() - CONVERSIONS[d.platform].maxEventAgeDays * DAY_MS);
      const rows = (await dbx.execute(sql`
        SELECT s.event_id FROM ad_conversion_sends s JOIN ad_conversion_events e ON e.id = s.event_id
        WHERE e.conversion_id = ${v.id} AND s.account_id = ${d.accountId} AND s.state = 'not_sent' AND s.reason = 'before_start'
          AND e.happened_at >= ${oldest.toISOString()}::timestamptz`)) as unknown as Array<{ event_id: string }>;
      byPlatform[d.platform] = (byPlatform[d.platform] ?? 0) + rows.length;
      keys.push(...rows.map((r) => ({ eventId: r.event_id, accountId: d.accountId })));
    }
  }
  // The set a person sees, as one value: the same events to the same accounts, or a mismatch.
  const digest = createHash("sha256").update(keys.map((k) => `${k.eventId}.${k.accountId}`).sort().join("\n")).digest("hex").slice(0, 32);
  return { count: keys.length, byPlatform, keys, digest };
}

/** A person who can manage Growth on the page; through a tool (or a member), an ask. */
export async function sendPastConversions(db: Db, by: User, id: string, input: ConversionStartInput, via: Via, now: Date = new Date()): Promise<Refused | { released: boolean; asked: boolean; count: number; sentence: string }> {
  const v = await getConversion(db, id);
  if (!v) return { error: CONVERSION_REFUSE.notFound };
  if (v.state !== "live" && v.state !== "paused") return { error: CONVERSION_REFUSE.pastNotLive };
  if (v.ask) return { error: CONVERSION_REFUSE.waiting };
  const past = await pastEvents(db, v, now);
  if (!past.count) return { error: CONVERSION_REFUSE.noPast };
  const right = startRightOf(by, via);
  // A person's own press lets go exactly the events the page showed them: their count and digest, or nothing.
  if (right === "release" && (Number(input.count) !== past.count || input.digest !== past.digest)) return { error: CHANGED_SINCE_LOOKED };
  return db.transaction(async (tx) => {
    if (right === "release") {
      await releasePast(tx, v, by, past.keys, now);
      return { released: true, asked: false, count: past.count, sentence: `Sending the ${past.count === 1 ? "1 past event" : `${past.count} past events`} each platform still takes.` };
    }
    await ask(tx, v, by, "past_events", v.fingerprint ?? "", noteOf(input.note), past.count, now);
    await tx.update(adConversions).set({ askedDigest: past.digest }).where(eq(adConversions.id, v.id));
    return { released: false, asked: true, count: past.count, sentence: ASK_WAITS };
  });
}

/**
 * Lets go exactly these held-back sends (the set a person saw), never a window: an event from before the start
 * collected later is held for its own decision.
 */
async function releasePast(tx: Tx, v: ConversionView, by: User, keys: ReadonlyArray<{ eventId: string; accountId: string }>, now: Date): Promise<void> {
  await tx.update(adConversions).set({ askedBy: null, askedAt: null, askNote: null, askedWhat: null, askedFingerprint: null, askedByAgent: false, askCount: null, askedDigest: null, updatedAt: now }).where(eq(adConversions.id, v.id));
  for (const k of keys) {
    await tx
      .update(adConversionSends)
      .set({ pastReleasedAt: now })
      .where(and(eq(adConversionSends.eventId, k.eventId), eq(adConversionSends.accountId, k.accountId), eq(adConversionSends.state, "not_sent"), eq(adConversionSends.reason, "before_start")));
  }
  // Those sends are decided again, by the platform's own window.
  const { replanSends } = await import("./collect");
  await replanSends(tx, v.id, now);
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.past_events_sent", targetType: "ad_conversion", targetId: v.id });
}

const decider = (by: User): string | null => (by.kind === "agent" || !canManage(by) ? CONVERSION_REFUSE.decide : null);

export async function releaseConversionAsk(db: Db, by: User, id: string, fingerprint: unknown, now: Date = new Date()): Promise<Refused | { released: true }> {
  const refused = decider(by);
  if (refused) return { error: refused };
  const v = await getConversion(db, id);
  if (!v?.ask) return { error: CONVERSION_REFUSE.noAsk };
  if (typeof fingerprint !== "string" || fingerprint !== v.fingerprint || fingerprint !== v.ask.fingerprint) return { error: CHANGED_SINCE_LOOKED };
  if (v.ask.for === "start" || v.ask.for === "release_changes") {
    const blocked = await blocker(db, v);
    if (blocked) return { error: blocked };
  }
  const past = v.ask.for === "past_events" ? await pastEvents(db, v, now) : null;
  if (past && past.count !== v.ask.count) return { error: CHANGED_SINCE_LOOKED };
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(adConversions).where(eq(adConversions.id, id)).for("update").limit(1);
    if (!row?.askedAt || row.askedFingerprint !== fingerprint) return { error: CHANGED_SINCE_LOOKED };
    if (row.askedWhat === "resume") {
      await tx.update(adConversions).set({ state: "live", askedBy: null, askedAt: null, askNote: null, askedWhat: null, askedFingerprint: null, askedByAgent: false, updatedAt: now }).where(eq(adConversions.id, id));
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.conversion_resumed", targetType: "ad_conversion", targetId: id });
    } else if (row.askedWhat === "past_events") {
      // The set the ask counted, and nothing collected since.
      if (!past || row.askedDigest !== past.digest) return { error: CHANGED_SINCE_LOOKED };
      await releasePast(tx, v, by, past.keys, now);
    } else {
      const copy = await releasedCopyOf(v, row, tx);
      if (conversionFingerprint(copy) !== fingerprint) return { error: CHANGED_SINCE_LOOKED };
      await doRelease(tx, v, copy, by, now);
    }
    await tellPerson(tx, row.askedBy, { topic: "answers", tone: "success", title: `${by.name} released ${v.name}`, body: "It sends now.", href: `/ads/conversions/${id}`, groupKey: `ad-conversion-answer:${id}` }, by.id);
    return { released: true as const };
  });
}

export async function sendBackConversionAsk(db: Db, by: User, id: string, reason: unknown, now: Date = new Date()): Promise<Refused | { sentBack: true }> {
  const refused = decider(by);
  if (refused) return { error: refused };
  const why = typeof reason === "string" ? reason.trim().slice(0, 1000) : "";
  if (!why) return { error: CONVERSION_REFUSE.reason };
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(adConversions).where(eq(adConversions.id, id)).for("update").limit(1);
    if (!row?.askedAt) return { error: CONVERSION_REFUSE.noAsk };
    await tx
      .update(adConversions)
      .set({ state: row.state === "waiting" ? "draft" : row.state, askedBy: null, askedAt: null, askNote: null, askedWhat: null, askedFingerprint: null, askedByAgent: false, askCount: null, sentBackReason: why, sentBackBy: by.id, sentBackAt: now, updatedAt: now })
      .where(eq(adConversions.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.conversion_sent_back", targetType: "ad_conversion", targetId: id, meta: { for: row.askedWhat } });
    await tellPerson(tx, row.askedBy, { topic: "answers", tone: "warning", title: `${by.name} sent back ${row.name}`, body: why, href: `/ads/conversions/${id}`, groupKey: `ad-conversion-answer:${id}` }, by.id);
    return { sentBack: true as const };
  });
}
