import { asc, eq, inArray, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage, MANAGE_REFUSAL } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { listeningFeeds, listeningSources } from "@/lib/db/schema";
import { enqueueJob } from "@/lib/jobs/service";
import { newId } from "@/lib/ids";
import { searchSettings, webAccess } from "./web-providers";
import { NETWORKS, SOCIAL_OPTIONS, type DataChoices } from "./data-options";
import { dataAccess, dataSettings, isDataSource } from "./data-settings";
import { WEB_OPTIONS } from "./web-options";
import { sealSourceSecrets } from "./box";
import { isSocialError } from "@/lib/social/errors";
import { hostOf } from "@/lib/social/networks/mastodon.server";
import { READ_LEASE_MS, setupProblem, STOPPED_TODAY, watchedSources, type SourceRow } from "../reading";
import { rightsForbidReuse } from "./feed-parse";
import { fetchFeed, FEEDS_MAX } from "./feeds";
import { subredditsOf } from "./bought";
import { checkServer, domainsOf, serversOf, SERVERS_MAX } from "./mastodon";
import { OPEN_SOURCES, sourceOf } from "./index";
import type { ListeningSource } from "./types";
import { FEED_REFUSE, MASTODON_COPY, SOURCE_REFUSE } from "./words";

/**
 * Changing a source is a manager's; anyone who can use Growth may ask for a read now, at most once every 10 minutes a
 * source. Never a secret.
 */

export const READ_NOW_EVERY_MS = 10 * 60_000;

export type SourceStateKind = "on" | "off" | "needs_setup" | "waiting" | "stopped_today" | "failing";

export interface SourceView {
  id: string;
  label: string;
  covers: string;
  cannot: string;
  terms: { url: string; read: string };
  everyMinutes: number;
  on: boolean;
  state: SourceStateKind;
  waitingUntil: Date | null;
  /** The source's own words, trimmed; never a token. */
  detail: string | null;
  lastReadAt: Date | null;
  lastFound: number;
  needs: ListeningSource["needs"];
  setUp: boolean;
  sendsToAi: boolean;
  /** Drawn when it reads less than it could. */
  note: string | null;
  setupProblem: string | null;
  dataChoices?: DataChoices;
  watchProblem?: string;
  servers: string[];
  /** What it does not check (Mastodon: deletions on other fediverse servers). */
  caveat: string | null;
}

export interface FeedView {
  id: string;
  url: string;
  title: string;
  state: "ok" | "failing" | "not_a_feed";
  detail: string | null;
  lastReadAt: Date | null;
}

export function stateOf(row: SourceRow, setUp: boolean, now: Date = new Date()): SourceStateKind {
  if (!row.isOn) return !setUp && sourceOf(row.id)?.showMissingWhenOff ? "needs_setup" : "off";
  if (!setUp) return "needs_setup";
  if (row.slowedUntil && row.slowedUntil > now) return row.stateDetail === STOPPED_TODAY ? "stopped_today" : "waiting";
  if (row.state === "failing") return "failing";
  return "on";
}

async function viewOf(db: DbOrTx, source: ListeningSource, row: SourceRow, now: Date): Promise<SourceView> {
  const problem = await setupProblem(db, row);
  const state = stateOf(row, problem === null, now);
  const paid = isDataSource(row.id) ? dataAccess(row.id, row.credentialBox) : null;
  const provider = paid && SOCIAL_OPTIONS[paid.provider];
  const choices = !paid ? null : "networks" in paid ? paid.networks.map(n => NETWORKS[n]).join(", ") : paid.listings.length === 1 ? "1 listing" : paid.listings.length + " listings";
  const search = row.id === "web_search" ? webAccess(row.credentialBox) : null;
  return {
    id: source.id,
    label: source.label,
    covers: source.covers,
    cannot: source.cannot,
    terms: provider ? { url: provider.terms, read: source.terms.read } : search ? { url: WEB_OPTIONS[search.provider].terms, read: source.terms.read } : source.terms,
    everyMinutes: Math.max(row.everyMinutes, source.everyMinutes),
    on: row.isOn,
    state,
    waitingUntil: state === "waiting" || state === "stopped_today" ? row.slowedUntil : null,
    detail: state === "failing" || state === "waiting" ? row.stateDetail : null,
    lastReadAt: row.lastReadAt,
    lastFound: row.lastFound,
    needs: source.needs,
    setUp: !!source.editor,
    sendsToAi: source.sendsToAi && row.sendsToAi,
    note: provider ? provider.name + " (" + choices + ")" : search ? WEB_OPTIONS[search.provider].name + " (" + Object.keys(search.monitors).length + " standing queries)" : (await source.note?.(db, row.cursors)) ?? null,
    setupProblem: problem,
    ...(paid && { dataChoices: "networks" in paid ? { provider: paid.provider, networks: paid.networks }
      : { provider: paid.provider, listings: paid.listings.map(t => t.site + " " + t.id).join("\n") } }),
    servers: source.servers?.(row.config) ?? [],
    caveat: source.caveat ?? null,
  };
}

export async function listSources(db: Db, now: Date = new Date()): Promise<SourceView[]> {
  const rows = await db.select().from(listeningSources).where(inArray(listeningSources.id, OPEN_SOURCES.map((s) => s.id)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const watched = await watchedSources(db);
  const out: SourceView[] = [];
  for (const source of OPEN_SOURCES) {
    const row = byId.get(source.id);
    if (!row) continue;
    const view = await viewOf(db, source, row, now);
    if (!watched.has(source.id)) view.watchProblem = SOURCE_REFUSE.readNowNoItems;
    if (view.state === "on" && await source.failing?.(db)) view.state = "failing";
    out.push(view);
  }
  return out;
}

export async function listFeeds(dbx: DbOrTx): Promise<FeedView[]> {
  const rows = await dbx.select().from(listeningFeeds).orderBy(asc(listeningFeeds.addedAt));
  return rows.map((r) => ({ id: r.id, url: r.url, title: r.title || new URL(r.url).hostname, state: r.state, detail: r.stateDetail, lastReadAt: r.lastReadAt }));
}

const managerRefusal = (by: User): string | null => (by.kind === "agent" || !canManage(by) ? MANAGE_REFUSAL : null);

/** Key entry is a person's action. Never echo it or copy it to audit or settings. */
export async function saveSourceKey(db: Db, by: User, id: string, value: string, remove: boolean, options?: Parameters<typeof searchSettings>[1] & Parameters<typeof dataSettings>[2]) {
  const error = managerRefusal(by);
  if (error) return { error };
  const source = sourceOf(id);
  if (!source || source.editor !== "key") return { error: SOURCE_REFUSE.unknown };
  const key = value.trim();
  if (!remove && (!key || key.length > 1024 || /[^!-~]/.test(key))) return { error: "Paste a valid key from the service." };
  const access = !remove && isDataSource(id) ? dataSettings(id, key, options)
    : !remove && id === "web_search" ? searchSettings(key, options) : { key };
  if ("error" in access) return access;
  return db.transaction(async tx => {
    const [row] = await tx.select().from(listeningSources).where(eq(listeningSources.id, id)).for("update");
    if (!row) return { error: SOURCE_REFUSE.unknown };
    if (remove && !row.credentialBox) return { changed: false };
    const credentialBox = remove ? null : sealSourceSecrets(id, access);
    await tx.update(listeningSources).set({ credentialBox, changedBy: by.id, changedAt: new Date(),
      ...(remove || id === "web_search" || isDataSource(id) ? { isOn: false, lastReadAt: null, lastFound: 0 } : {}), state: "ok", stateDetail: null }).where(eq(listeningSources.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "listening.source_set_up",
      targetType: "listening_source", targetId: id, meta: { source: id, removed: remove, ...("provider" in access ? { provider: access.provider, storage_allowed: true } : {}) } });
    return { changed: true };
  });
}

export interface SourceInput {
  source: unknown;
  on?: unknown;
  /** The whole list; a new one is checked as Mastodon. */
  mastodonServers?: unknown;
  /** The whole list; empty reads all of Reddit. Its app is set up on the screen only. */
  subreddits?: unknown;
}

export interface CheckedServer {
  server: string;
  title: string;
  rules: string[];
  /** Carried by its local accounts' handles; it may differ from its address. */
  domain: string;
}

/** Each new one is checked once. */
async function serversFrom(raw: unknown, have: readonly string[], now: Date): Promise<Refused | { servers: string[]; checked: CheckedServer[] }> {
  if (!Array.isArray(raw)) return { error: MASTODON_COPY.noServer };
  const hosts: string[] = [];
  for (const v of raw) {
    const host = typeof v === "string" ? hostOf(v) : null;
    if (!host) return { error: MASTODON_COPY.noServer };
    if (!hosts.includes(host)) hosts.push(host);
  }
  if (hosts.length > SERVERS_MAX) return { error: MASTODON_COPY.tooMany };
  const checked: CheckedServer[] = [];
  for (const host of hosts.filter((h) => !have.includes(h))) {
    try {
      const s = await checkServer(host, now);
      checked.push({ server: host, title: s.title, rules: s.rules, domain: s.domain });
    } catch {
      return { error: MASTODON_COPY.notMastodon(host) };
    }
  }
  return { servers: hosts, checked };
}

/** A manager's. Unchanged writes nothing. */
export async function updateListeningSource(db: Db, by: User, input: SourceInput, now: Date = new Date()): Promise<Refused | { source: SourceView; changed: boolean; checked: CheckedServer[] }> {
  const no = managerRefusal(by);
  if (no) return { error: no };
  const source = typeof input.source === "string" ? sourceOf(input.source) : null;
  if (!source) return { error: SOURCE_REFUSE.unknown };
  if (input.on !== undefined && typeof input.on !== "boolean") return { error: "Say on as true or false." };
  if (input.mastodonServers !== undefined && source.editor !== "mastodon") return { error: SOURCE_REFUSE.notHere };
  if (input.subreddits !== undefined && source.editor !== "reddit") return { error: SOURCE_REFUSE.notHere };
  const subreddits = input.subreddits !== undefined ? subredditsOf(input.subreddits) : null;
  if (subreddits && !Array.isArray(subreddits)) return subreddits;
  const [current] = await db.select().from(listeningSources).where(eq(listeningSources.id, source.id));
  if (!current) return { error: SOURCE_REFUSE.unknown };
  // Asked before anything is written: a refused one changes nothing.
  const servers = input.mastodonServers !== undefined ? await serversFrom(input.mastodonServers, serversOf(current.config), now) : null;
  if (servers && isRefusal(servers)) return servers;
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(listeningSources).where(eq(listeningSources.id, source.id)).for("update");
    if (!row) return { error: SOURCE_REFUSE.unknown };
    const on = input.on as boolean | undefined;
    if (on === true) {
      const config = servers ? { ...row.config, servers: servers.servers } : row.config;
      const error = await setupProblem(tx, { ...row, config });
      if (error) return { error };
    }
    let subChanged = false;
    if (subreddits) {
      const before = (row.config.subreddits as string[] | undefined) ?? [];
      if (before.join("+") !== subreddits.join("+")) {
        subChanged = true;
        const [next] = await tx.update(listeningSources).set({ config: { ...row.config, subreddits }, changedBy: by.id, changedAt: now }).where(eq(listeningSources.id, source.id)).returning();
        await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "listening.source_set_up", targetType: "listening_source", targetId: source.id, meta: { source: source.id, subreddits: subreddits.length } });
        Object.assign(row, next);
      }
    }
    const switching = on !== undefined && on !== row.isOn;
    const before = servers ? serversOf(row.config) : [];
    const setting = !!servers && (servers.servers.length !== before.length || servers.servers.some((h, i) => h !== before[i]));
    const turnsOn = setting && !row.isOn && on === undefined && before.length === 0 && servers!.servers.length > 0;
    if (!switching && !setting) return { source: await viewOf(tx, source, row, now), changed: subChanged, checked: servers?.checked ?? [] };
    const [next] = await tx
      .update(listeningSources)
      .set({
        changedBy: by.id,
        changedAt: now,
        ...(switching ? { isOn: on, ...(on ? { nextReadAt: now, state: "ok" as const, stateDetail: null } : {}) } : {}),
        ...(setting
          ? {
              config: {
                ...row.config,
                servers: servers!.servers,
                domains: Object.fromEntries(servers!.servers.map((h) => [h, servers!.checked.find((c) => c.server === h)?.domain ?? domainsOf(row.config)[h] ?? h])),
              },
              nextReadAt: now,
            }
          : {}),
        // The first server turns Mastodon on, as the first feed does the feeds.
        ...(turnsOn ? { isOn: true } : {}),
      })
      .where(eq(listeningSources.id, source.id))
      .returning();
    if (switching) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "listening.source_changed", targetType: "listening_source", targetId: source.id, meta: { source: source.id, on: on! } });
    if (setting) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "listening.source_set_up", targetType: "listening_source", targetId: source.id, meta: { source: source.id, servers: servers!.servers.length, turned_on: turnsOn } });
    return { source: await viewOf(tx, source, next!, now), changed: true, checked: servers?.checked ?? [] };
  });
}

const isRefusal = (v: object): v is Refused => "error" in v;

/** Never while it waits. */
export async function readSourceNow(db: Db, by: User, sourceId: unknown, now: Date = new Date()): Promise<Refused | { asked: true }> {
  void by;
  const source = typeof sourceId === "string" ? sourceOf(sourceId) : null;
  if (!source) return { error: SOURCE_REFUSE.unknown };
  const [row] = await db.select().from(listeningSources).where(eq(listeningSources.id, source.id));
  if (!row) return { error: SOURCE_REFUSE.unknown };
  const error = await setupProblem(db, row);
  if (error) return { error };
  if (!row.isOn) return { error: SOURCE_REFUSE.readNowOff };
  if (!(await watchedSources(db)).has(source.id)) return { error: SOURCE_REFUSE.readNowNoItems };
  if (row.slowedUntil && row.slowedUntil > now) return { error: row.stateDetail === STOPPED_TODAY ? SOURCE_REFUSE.readNowStopped : SOURCE_REFUSE.readNowWaiting };
  const cursors = row.cursors as Record<string, unknown>;
  const timeOf = (k: string) => (typeof cursors[k] === "string" ? Date.parse(cursors[k] as string) || 0 : 0);
  // A read really running (its mark is younger than a run's lease) finishes first.
  if (now.getTime() - timeOf("__running") < READ_LEASE_MS) return { error: SOURCE_REFUSE.readNowBusy };
  const lastAt = Math.max(timeOf("__readNowAt"), timeOf("__tried"));
  if (now.getTime() - lastAt < READ_NOW_EVERY_MS) return { error: SOURCE_REFUSE.readNowSoon(Math.ceil((READ_NOW_EVERY_MS - (now.getTime() - lastAt)) / 60_000)) };
  await db
    .update(listeningSources)
    .set({ nextReadAt: now, cursors: sql`${listeningSources.cursors} || jsonb_build_object('__readNowAt', ${now.toISOString()}::text)` })
    .where(eq(listeningSources.id, source.id));
  const bucket = Math.floor(now.getTime() / READ_NOW_EVERY_MS);
  await enqueueJob(db, "listening.read", { source: source.id }, { idempotencyKey: `listening.read:${source.id}:now:${bucket}` });
  return { asked: true };
}

/** A manager's. Fetched once to check it is RSS or Atom and whether its rights allow this use. */
export async function addListeningFeed(db: Db, by: User, rawUrl: unknown, now: Date = new Date()): Promise<Refused | { feed: FeedView; turnedOn: boolean }> {
  const no = managerRefusal(by);
  if (no) return { error: no };
  let url: URL;
  try {
    url = new URL(typeof rawUrl === "string" ? rawUrl.trim() : "");
  } catch {
    return { error: FEED_REFUSE.address };
  }
  if (url.protocol === "http:") return { error: FEED_REFUSE.https };
  if (url.protocol !== "https:" || url.username || url.password) return { error: FEED_REFUSE.address };
  // Reddit is read only through the company's own approved Reddit app, never its feeds.
  if (/(^|\.)(reddit\.com|redd\.it)$/i.test(url.hostname)) return { error: FEED_REFUSE.reddit };
  url.hash = "";
  const address = url.toString();
  const have = await db.select({ id: listeningFeeds.id, url: listeningFeeds.url }).from(listeningFeeds);
  if (have.some((f) => f.url === address)) return { error: FEED_REFUSE.already };
  if (have.length >= FEEDS_MAX) return { error: FEED_REFUSE.tooMany };
  let got: Awaited<ReturnType<typeof fetchFeed>>;
  try {
    got = await fetchFeed(address, now);
  } catch (err) {
    return { error: FEED_REFUSE.unreachable(isSocialError(err) ? err.detail : "it did not answer.") };
  }
  if (got.unchanged || !got.feed) return { error: FEED_REFUSE.notFeed };
  if (rightsForbidReuse(got.feed.rights)) return { error: FEED_REFUSE.rights(got.feed.rights!.slice(0, 300)) };
  const feed = got.feed;
  return db.transaction(async (tx) => {
    const id = newId("lfd");
    const inserted = await tx
      .insert(listeningFeeds)
      .values({ id, url: address, title: (feed.title || url.hostname).slice(0, 200), etag: null, lastModified: null, addedBy: by.id, addedAt: now })
      .onConflictDoNothing()
      .returning();
    if (!inserted.length) return { error: FEED_REFUSE.already };
    const [source] = await tx.select().from(listeningSources).where(eq(listeningSources.id, "feeds")).for("update");
    const turnedOn = !!source && !source.isOn && have.length === 0;
    if (turnedOn) await tx.update(listeningSources).set({ isOn: true, nextReadAt: now, changedBy: by.id, changedAt: now }).where(eq(listeningSources.id, "feeds"));
    else await tx.update(listeningSources).set({ nextReadAt: now }).where(eq(listeningSources.id, "feeds"));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "listening.feed_added", targetType: "listening_feed", targetId: id, meta: { turned_on: turnedOn } });
    const r = inserted[0]!;
    return { feed: { id: r.id, url: r.url, title: r.title, state: r.state, detail: r.stateDetail, lastReadAt: r.lastReadAt }, turnedOn };
  });
}

/** What it brought stays. */
export async function removeListeningFeed(db: Db, by: User, feedId: unknown): Promise<Refused | { removed: true }> {
  const no = managerRefusal(by);
  if (no) return { error: no };
  if (typeof feedId !== "string") return { error: FEED_REFUSE.notFound };
  return db.transaction(async (tx) => {
    const gone = await tx.delete(listeningFeeds).where(eq(listeningFeeds.id, feedId)).returning({ id: listeningFeeds.id });
    if (!gone.length) return { error: FEED_REFUSE.notFound };
    await tx.update(listeningSources).set({ cursors: sql`${listeningSources.cursors} - ${`feed:${feedId}`}` }).where(eq(listeningSources.id, "feeds"));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "listening.feed_removed", targetType: "listening_feed", targetId: feedId });
    return { removed: true as const };
  });
}
