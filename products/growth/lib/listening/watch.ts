import { sourceOf } from "./sources";
import { AGENT_SOURCE } from "./source-policy";
import { and, asc, eq, gte, inArray, isNull, ne, sql } from "drizzle-orm";
import { isRefused, type Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage, MANAGE_REFUSAL } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { ownCompanyName } from "@/lib/company/name";
import type { Db, DbOrTx } from "@/lib/db/client";
import { listeningSources, mentionDays, sendingDomains, socialAccounts, watchItems, type StoredTerm, type ToInbox, type WatchKind, type WatchState } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { workspaceProfile } from "@/lib/settings/workspace";
import { getListeningSettings } from "./settings";
import { termText } from "./match";
import { parseTerms, WATCH_LIMITS } from "./terms";
import { lockWatchList, watchUsage } from "./watch-limits";
import { TO_INBOX_DEFAULT, WATCH_KINDS, WATCH_REFUSE } from "./words";

/**
 * A manager changes it, everyone reads it. Nothing is collected about anyone until a manager saves an item, so the
 * first item is only suggested.
 */

export type WatchRow = typeof watchItems.$inferSelect;

export interface WatchItemView {
  id: string;
  kind: WatchKind;
  name: string;
  terms: StoredTerm[];
  ruleOut: string[];
  accountIds: string[];
  languages: string[];
  sources: string[];
  inboxIntents: string[];
  toInbox: ToInbox;
  state: WatchState;
  position: number;
  /** The last 14 UTC days, oldest first. */
  days: number[];
  sevenDays: number;
  updatedAt: Date;
}

export interface WatchInput {
  kind?: unknown;
  name?: unknown;
  terms?: unknown;
  rule_out?: unknown;
  account_ids?: unknown;
  languages?: unknown;
  sources?: unknown;
  inbox_intents?: unknown;
  to_inbox?: unknown;
  state?: unknown;
}

const KINDS = WATCH_KINDS.map((k) => k.kind);
const STATES: readonly WatchState[] = ["on", "paused", "archived"];
const TO_INBOX: readonly ToInbox[] = ["all", "unhappy", "none", "intents"];

const DAY_MS = 86_400_000;
const utcDay = (d: Date) => d.toISOString().slice(0, 10);

export async function listWatchItems(dbx: DbOrTx, opts: { state?: WatchState | "all" } = {}, now: Date = new Date()): Promise<WatchItemView[]> {
  const state = opts.state ?? "live";
  const where = state === "all" ? sql`true` : state === "live" ? ne(watchItems.state, "archived") : eq(watchItems.state, state);
  const rows = await dbx.select().from(watchItems).where(where).orderBy(asc(watchItems.position), asc(watchItems.createdAt));
  const counts = await dayCounts(dbx, rows.map((r) => r.id), now);
  const order = (k: WatchKind) => KINDS.indexOf(k);
  return rows.sort((a, b) => order(a.kind) - order(b.kind) || a.position - b.position).map((r) => viewOf(r, counts.get(r.id), now));
}

export async function getWatchItem(dbx: DbOrTx, id: string, now: Date = new Date()): Promise<WatchItemView | null> {
  const [row] = await dbx.select().from(watchItems).where(eq(watchItems.id, id)).limit(1);
  if (!row) return null;
  return viewOf(row, (await dayCounts(dbx, [id], now)).get(id), now);
}

async function dayCounts(dbx: DbOrTx, ids: string[], now: Date): Promise<Map<string, Map<string, number>>> {
  const out = new Map<string, Map<string, number>>();
  if (!ids.length) return out;
  const from = utcDay(new Date(now.getTime() - 13 * DAY_MS));
  const rows = await dbx
    .select({ id: mentionDays.watchItemId, day: mentionDays.day, n: sql<number>`sum(${mentionDays.mentions} - ${mentionDays.offTopic})::int` })
    .from(mentionDays)
    .where(and(sql`${mentionDays.watchItemId} = ANY(${sql.param(ids)}::text[])`, gte(mentionDays.day, from)))
    .groupBy(mentionDays.watchItemId, mentionDays.day);
  for (const r of rows) {
    const m = out.get(r.id) ?? new Map<string, number>();
    m.set(String(r.day), Number(r.n));
    out.set(r.id, m);
  }
  return out;
}

function viewOf(r: WatchRow, days: Map<string, number> | undefined, now: Date): WatchItemView {
  const series = Array.from({ length: 14 }, (_, i) => days?.get(utcDay(new Date(now.getTime() - (13 - i) * DAY_MS))) ?? 0);
  return {
    id: r.id,
    kind: r.kind,
    name: r.name,
    terms: r.terms,
    ruleOut: r.exclude.map((e) => e.v),
    accountIds: r.accountIds,
    languages: r.languages,
    sources: r.sources,
    inboxIntents: r.inboxIntents,
    toInbox: r.toInbox,
    state: r.state,
    position: r.position,
    days: series,
    sevenDays: series.slice(7).reduce((a, b) => a + b, 0),
    updatedAt: r.updatedAt,
  };
}

export async function wordsUsed(dbx: DbOrTx): Promise<number> {
  return (await watchUsage(dbx)).words;
}

/** "&" or "-" alone would match nothing a person meant. */
const LETTER = /[\p{L}\p{N}]/u;

const strings = (v: unknown): string[] | null => (Array.isArray(v) && v.every((s) => typeof s === "string") ? (v as string[]) : null);

interface Clean {
  kind?: WatchKind;
  name?: string;
  terms?: StoredTerm[];
  exclude?: Array<{ v: string }>;
  accountIds?: string[];
  languages?: string[];
  sources?: string[];
  inboxIntents?: string[];
  toInbox?: ToInbox;
  state?: WatchState;
}

async function clean(dbx: DbOrTx, input: WatchInput, kind: WatchKind | undefined, row?: WatchRow): Promise<Refused | Clean> {
  const out: Clean = {};
  if (input.kind !== undefined) {
    if (!KINDS.includes(input.kind as WatchKind)) return { error: WATCH_REFUSE.kind };
    out.kind = input.kind as WatchKind;
  }
  if (input.name !== undefined) {
    const name = typeof input.name === "string" ? input.name.trim().replace(/\s+/gu, " ") : "";
    if (!name) return { error: WATCH_REFUSE.name };
    if (name.length > WATCH_LIMITS.name) return { error: WATCH_REFUSE.nameLong };
    out.name = name;
  }
  if (input.terms !== undefined) {
    const tokens = strings(input.terms);
    if (!tokens) return { error: WATCH_REFUSE.shape };
    const terms = parseTerms(tokens);
    if (!terms.length) return { error: WATCH_REFUSE.noTerms };
    const blank = terms.find((t) => !LETTER.test(t.v));
    if (blank) return { error: WATCH_REFUSE.noLetters(termText(blank)) };
    if (terms.length > WATCH_LIMITS.wordsPerItem) return { error: WATCH_REFUSE.tooManyTerms };
    const long = terms.find((t) => t.v.length > WATCH_LIMITS.wordChars);
    if (long) return { error: WATCH_REFUSE.termLong(termText(long)) };
    out.terms = terms;
  }
  if (input.rule_out !== undefined) {
    const tokens = strings(input.rule_out);
    if (!tokens) return { error: WATCH_REFUSE.shape };
    const seen = new Set<string>();
    const phrases = tokens.map((t) => t.normalize("NFKC").trim().replace(/^["“”]|["“”]$/gu, "").replace(/\s+/gu, " ")).filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()));
    if (phrases.length > WATCH_LIMITS.ruleOuts) return { error: WATCH_REFUSE.tooManyRuleOuts };
    const blank = phrases.find((p) => !LETTER.test(p));
    if (blank) return { error: WATCH_REFUSE.noLetters(blank) };
    const long = phrases.find((p) => p.length > WATCH_LIMITS.wordChars);
    if (long) return { error: WATCH_REFUSE.termLong(long) };
    out.exclude = phrases.map((v) => ({ v }));
  }
  if (input.account_ids !== undefined) {
    const ids = strings(input.account_ids);
    if (!ids) return { error: WATCH_REFUSE.shape };
    const unique = [...new Set(ids)];
    if (unique.length && (out.kind ?? kind) !== "company") return { error: WATCH_REFUSE.accountsKind };
    if (unique.length) {
      const company = await dbx
        .select({ id: socialAccounts.id })
        .from(socialAccounts)
        .where(and(inArray(socialAccounts.id, unique), isNull(socialAccounts.ownerId), ne(socialAccounts.state, "disconnected")));
      if (company.length !== unique.length) return { error: WATCH_REFUSE.accounts };
    }
    out.accountIds = unique;
  }
  if (input.languages !== undefined) {
    const langs = strings(input.languages);
    if (!langs) return { error: WATCH_REFUSE.shape };
    const clean = [...new Set(langs.map((l) => l.trim().toLowerCase()).filter(Boolean))];
    const bad = clean.find((l) => !/^[a-z]{2}$/u.test(l));
    if (bad) return { error: WATCH_REFUSE.language(bad) };
    out.languages = clean;
  }
  if (input.sources !== undefined) {
    const ids = strings(input.sources);
    if (!ids) return { error: WATCH_REFUSE.shape };
    const unique = [...new Set(ids)];
    if (unique.length) {
      const known = new Set((await dbx.select({ id: listeningSources.id }).from(listeningSources)).map((r) => r.id));
      known.add(AGENT_SOURCE.id);
      const bad = unique.find((s) => !known.has(s));
      if (bad) return { error: WATCH_REFUSE.source(bad) };
    }
    out.sources = unique;
  }
  if (input.to_inbox !== undefined) {
    if (!TO_INBOX.includes(input.to_inbox as ToInbox)) return { error: WATCH_REFUSE.toInbox };
    out.toInbox = input.to_inbox as ToInbox;
  }
  if (input.inbox_intents !== undefined || out.toInbox !== undefined || (row?.toInbox === "intents" && input.state === "on")) {
    if ((out.toInbox ?? row?.toInbox) === "intents") {
      const names = input.inbox_intents === undefined ? row?.inboxIntents : input.inbox_intents;
      const settings = await getListeningSettings(dbx);
      if (!Array.isArray(names) || !names.length || names.some(i => !settings.intents.includes(i))) {
        return { error: "Choose at least one of the intents defined in Settings, Listening." };
      }
      out.inboxIntents = [...new Set<string>(names)];
    } else {
      if (input.inbox_intents !== undefined) return { error: "Choose selected intents as the inbox rule first." };
      if (row?.inboxIntents.length) out.inboxIntents = [];
    }
  }
  if (input.state !== undefined) {
    if (!STATES.includes(input.state as WatchState)) return { error: WATCH_REFUSE.state };
    out.state = input.state as WatchState;
  }
  return out;
}

async function limitsRefusal(dbx: DbOrTx, itemId: string | undefined, on: boolean, words: number): Promise<Refused | null> {
  if (!on) return null;
  const { watchItemsLimit, watchWordsLimit } = await getListeningSettings(dbx);
  const others = await watchUsage(dbx, itemId);
  if (others.items + 1 > watchItemsLimit) return { error: WATCH_REFUSE.itemsOn(watchItemsLimit) };
  if (others.words + words > watchWordsLimit) return { error: WATCH_REFUSE.wordsInAll(others.words + words, watchWordsLimit) };
  return null;
}

const managerOnly = (by: User): Refused | null => (by.kind === "agent" || !canManage(by) ? { error: MANAGE_REFUSAL } : null);

/** A manager's. */
export async function createWatchItem(db: Db, by: User, input: WatchInput): Promise<Refused | WatchItemView> {
  const no = managerOnly(by);
  if (no) return no;
  if (input.kind === undefined) return { error: WATCH_REFUSE.kind };
  if (input.name === undefined) return { error: WATCH_REFUSE.name };
  if (input.terms === undefined) return { error: WATCH_REFUSE.noTerms };
  return db.transaction(async (tx) => {
    // One change to the list at a time, so two saves cannot pass the limits together.
    await lockWatchList(tx);
    const c = await clean(tx, input, undefined);
    if (isRefused(c)) return c;
    const state = c.state ?? "on";
    const limit = await limitsRefusal(tx, undefined, state === "on", c.terms!.length);
    if (limit) return limit;
    const [last] = await tx.select({ p: sql<number>`coalesce(max(${watchItems.position}), -1)::int` }).from(watchItems).where(eq(watchItems.kind, c.kind!));
    const id = newId("wch");
    await tx.insert(watchItems).values({
      id,
      kind: c.kind!,
      name: c.name!,
      terms: c.terms!,
      exclude: c.exclude ?? [],
      accountIds: c.accountIds ?? [],
      languages: c.languages ?? [],
      sources: c.sources ?? [],
      inboxIntents: c.inboxIntents ?? [],
      toInbox: c.toInbox ?? TO_INBOX_DEFAULT[c.kind!],
      state,
      position: Number(last?.p ?? -1) + 1,
      createdBy: by.id,
      updatedBy: by.id,
    });
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "listening.watch_created", targetType: "watch_item", targetId: id, meta: { kind: c.kind!, words: c.terms!.length } });
    return (await getWatchItem(tx, id))!;
  });
}

const FIELD_NAMES: ReadonlyArray<[keyof Clean, string]> = [
  ["kind", "kind"],
  ["name", "name"],
  ["terms", "terms"],
  ["exclude", "rule_out"],
  ["accountIds", "account_ids"],
  ["languages", "languages"],
  ["sources", "sources"],
  ["inboxIntents", "inbox_intents"],
  ["toInbox", "to_inbox"],
];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** `changed` names the fields that moved, in the tool's names. */
export async function updateWatchItem(db: Db, by: User, id: string, input: WatchInput): Promise<Refused | { item: WatchItemView; changed: string[] }> {
  const no = managerOnly(by);
  if (no) return no;
  return db.transaction(async (tx) => {
    await lockWatchList(tx);
    const [row] = await tx.select().from(watchItems).where(eq(watchItems.id, id)).limit(1).for("update");
    if (!row) return { error: WATCH_REFUSE.notFound };
    const c = await clean(tx, input, row.kind, row);
    if (isRefused(c)) return c;
    // An item that stops being the company's lets its accounts go.
    if (c.kind && c.kind !== "company" && row.accountIds.length && c.accountIds === undefined) c.accountIds = [];
    const now: Record<string, unknown> = { kind: row.kind, name: row.name, terms: row.terms, exclude: row.exclude, accountIds: row.accountIds, languages: row.languages, sources: row.sources, inboxIntents: row.inboxIntents, toInbox: row.toInbox };
    const fields = FIELD_NAMES.filter(([k]) => c[k] !== undefined && !same(c[k], now[k]));
    const stateChanged = c.state !== undefined && c.state !== row.state;
    if (!fields.length && !stateChanged) return { item: (await getWatchItem(tx, id))!, changed: [] };
    const nextState = c.state ?? row.state;
    const words = (c.terms ?? row.terms).length;
    // The limits bite when the item is on after the change and it holds more than before, or comes back on.
    if (nextState === "on" && (row.state !== "on" || words > row.terms.length)) {
      const limit = await limitsRefusal(tx, id, true, words);
      if (limit) return limit;
    }
    const set: Partial<typeof watchItems.$inferInsert> = { updatedBy: by.id, updatedAt: new Date() };
    for (const [k] of fields) (set as Record<string, unknown>)[k] = c[k];
    if (stateChanged) set.state = nextState;
    if (c.kind && c.kind !== row.kind) {
      const [last] = await tx.select({ p: sql<number>`coalesce(max(${watchItems.position}), -1)::int` }).from(watchItems).where(eq(watchItems.kind, c.kind));
      set.position = Number(last?.p ?? -1) + 1;
    }
    await tx.update(watchItems).set(set).where(eq(watchItems.id, id));
    if (fields.length) {
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "listening.watch_changed", targetType: "watch_item", targetId: id, meta: { fields: fields.map(([, n]) => n).join(",") } });
    }
    if (stateChanged) {
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "listening.watch_state", targetType: "watch_item", targetId: id, meta: { state: nextState } });
    }
    return { item: (await getWatchItem(tx, id))!, changed: [...fields.map(([, n]) => n), ...(stateChanged ? ["state"] : [])] };
  });
}

export async function companyAccounts(dbx: DbOrTx): Promise<Array<{ id: string; network: string; handle: string; displayName: string }>> {
  return dbx
    .select({ id: socialAccounts.id, network: socialAccounts.network, handle: socialAccounts.handle, displayName: socialAccounts.displayName })
    .from(socialAccounts)
    .where(and(isNull(socialAccounts.ownerId), ne(socialAccounts.state, "disconnected")))
    .orderBy(asc(socialAccounts.network), asc(socialAccounts.handle));
}

export async function sourceChoices(dbx: DbOrTx): Promise<Array<{ id: string; label: string }>> {
  const rows = await dbx.select({ id: listeningSources.id, label: listeningSources.label }).from(listeningSources).orderBy(asc(listeningSources.kind), asc(listeningSources.label));
  return [...rows.map(({ id, label }) => ({ id, label: sourceOf(id)?.label ?? label })), AGENT_SOURCE];
}

/** Left out of the suggested phrase ("Larkmoor Supply Co." is "Larkmoor Supply"). */
const LEGAL = new Set(["co", "corp", "corporation", "inc", "incorporated", "ltd", "limited", "llc", "llp", "lp", "plc", "gmbh", "ag", "kg", "sa", "sas", "sarl", "srl", "spa", "bv", "nv", "pty", "pte", "oy", "ab", "as", "kk", "&", "and"]);
/** Taken off a sending domain to give the company's web address. */
const MAIL_LABELS = new Set(["mail", "email", "e", "m", "news", "newsletter", "send", "mg", "em", "bounce", "info", "hello", "marketing", "updates"]);

/** Null when nothing is left. */
export function nameWithoutLegalForm(name: string): string | null {
  const words = name.trim().split(/\s+/u).filter(Boolean);
  while (words.length && LEGAL.has(words.at(-1)!.toLowerCase().replace(/[.,]+$/u, ""))) words.pop();
  const left = words.join(" ").replace(/[,]+$/u, "").trim();
  return left || null;
}

async function companyDomain(db: DbOrTx, profileDomain: string | null | undefined): Promise<string | null> {
  if (profileDomain) return profileDomain;
  const [live] = await db.select({ domain: sendingDomains.domain }).from(sendingDomains).where(isNull(sendingDomains.removedAt)).orderBy(asc(sendingDomains.createdAt)).limit(1);
  if (!live) return null;
  const labels = live.domain.toLowerCase().split(".");
  return labels.length > 2 && MAIL_LABELS.has(labels[0]!) ? labels.slice(1).join(".") : labels.join(".");
}

/**
 * Saved only on Save. Null once any item ever existed, archived ones included (an archive is a choice a person made).
 * This app's own name never stands in for the company's.
 */
export async function suggestFirstItem(db: DbOrTx): Promise<{ kind: "company"; name: string; terms: string[]; accountIds: string[] } | null> {
  const [any] = await db.select({ id: watchItems.id }).from(watchItems).limit(1);
  if (any) return null;
  const profile = await workspaceProfile();
  const name = (profile?.name ?? (await ownCompanyName(db)) ?? "").trim();
  const core = name ? nameWithoutLegalForm(name) : null;
  const domain = await companyDomain(db, profile?.domain);
  const accounts = await companyAccounts(db);
  const terms = [
    ...(core ? [core.includes(" ") ? `"${core}"` : core] : []),
    ...(domain ? [domain] : []),
    ...accounts.filter((a) => a.network === "bluesky" || a.network === "mastodon").map((a) => (a.handle.startsWith("@") ? a.handle : `@${a.handle}`)),
  ];
  if (!terms.length) return null;
  return { kind: "company", name, terms: [...new Set(terms)], accountIds: accounts.map((a) => a.id) };
}
