import { createHash } from "node:crypto";
import { and, eq, gte, inArray, ne, or, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { listeningSources, mentions, socialAccounts, watchItems, type MentionKind, type MentionParent } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { isForgotten, lockAuthor } from "./forget";
import { authorKeyOfAccount, linkedinSlug } from "./identity";
import { match, namedAccount, type MatchItem, type MatchTerm } from "./match";
import { MESSAGE_INBOXES } from "./own/inboxes";
import type { Heard } from "./own/types";
import { getListeningSettings } from "./settings";
import { keepingDays } from "./words";
import { sourceOf } from "./sources";
import { AGENT_SOURCE, sourceHours } from "./source-policy";
import type { Candidate } from "./sources/types";

/**
 * Only a local match is kept: a source's own search is only a way to find candidates. Never kept at all: a forgotten
 * author (read under the author's lock, `./forget.ts`), a private or direct post, a post the network redacted, what
 * listening heard from an author who asked to stay out of search, and anything any connected account wrote.
 * One item is one row however it is heard: by `(source, remote_id)`, by `(network, remote_id)` for a social post, by
 * `url_key` for a web story. Every text is cleaned before it is kept, and one candidate that cannot be stored is
 * counted and loses nothing else of the batch.
 */

/** Per source (the company's own channels: each account); past it, it stops until midnight UTC. */
export const DAILY_STORE_LIMIT = 20_000;
export const WORDS_MAX = 5_000;
const TITLE_MAX = 1_000;
/** A btree row holds about 2,700 bytes. */
const KEY_BYTES = 1_000;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** Labels that keep a post out of Growth, whoever heard it, and the one that keeps it out of what listening hears. */
const REDACTED = new Set(["!takedown", "!suspend"]);
const UNSEARCHABLE = "!no-unauthenticated";

export type Incoming = Candidate | Heard;

export interface Stored {
  id: string;
  kind: MentionKind;
  inInbox: boolean;
  watchItemIds: string[];
}

export interface IntakeResult {
  stored: Stored[];
  merged: Stored[];
  skipped: { unmatched: number; forgotten: number; private: number; own: number; hidden: number; duplicate: number; folded: number; failed: number };
  /** Nothing more is stored from it until midnight UTC. */
  stopped: boolean;
}

const isHeard = (c: Incoming): c is Heard => "kind" in c && (c.kind === "comment" || c.kind === "addressed" || c.kind === "review" || c.kind === "message");
const handleOf = (h: string) => (h.startsWith("@") ? h.slice(1) : h);

/** No NUL and no lone surrogate: Postgres refuses both. */
export function cleanText(s: string): string;
export function cleanText(s: string | null | undefined): string | null;
export function cleanText(s: string | null | undefined): string | null {
  if (s === null || s === undefined) return null;
  return s.replace(/\u0000/gu, "").replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");
}
export const fitKey = (key: string): string => (Buffer.byteLength(key, "utf8") > KEY_BYTES ? `sha256:${createHash("sha256").update(key).digest("hex")}` : key);

const cleanParent = (p: MentionParent | null | undefined): MentionParent | null =>
  p ? { remote_id: cleanText(p.remote_id), url: cleanText(p.url), ...(p.words !== undefined ? { words: cleanText(p.words) } : {}), ...(p.author_name !== undefined ? { author_name: cleanText(p.author_name) } : {}) } : null;

interface ItemAccount {
  id: string;
  network: string;
  handle: string;
  did?: string;
}

/** A company item hears its accounts' handles too, a Bluesky one by its DID as well. */
export async function itemsFor(db: DbOrTx, source: string): Promise<{ items: Array<MatchItem & { toInbox: string }>; accounts: ItemAccount[] }> {
  const rows = (await db.select().from(watchItems).where(eq(watchItems.state, "on")).orderBy(watchItems.createdAt, watchItems.id)).filter((r) => !r.sources.length || r.sources.includes(source));
  const accountIds = [...new Set(rows.flatMap((r) => r.accountIds))];
  const found = accountIds.length
    ? await db
        .select({ id: socialAccounts.id, network: socialAccounts.network, handle: socialAccounts.handle, remoteId: socialAccounts.remoteId, server: socialAccounts.server })
        .from(socialAccounts)
        .where(and(inArray(socialAccounts.id, accountIds), ne(socialAccounts.state, "disconnected")))
    : [];
  const byId = new Map<string, ItemAccount>(
    found
      .filter((a) => a.network === "bluesky" || a.network === "mastodon")
      .map((a) => [a.id, { id: a.id, network: a.network, handle: a.network === "mastodon" && a.server && !handleOf(a.handle).includes("@") ? `${handleOf(a.handle)}@${a.server}` : handleOf(a.handle), ...(a.network === "bluesky" ? { did: a.remoteId } : {}) }]),
  );
  const items = rows.map((r) => {
    const handles: MatchTerm[] = r.accountIds.flatMap((id) => {
      const a = byId.get(id);
      return a ? [{ t: "handle" as const, v: a.handle, network: a.network, ...(a.did ? { did: a.did } : {}) }] : [];
    });
    return { id: r.id, terms: [...r.terms, ...handles], exclude: r.exclude, languages: r.languages, toInbox: r.toInbox };
  });
  const companyAccounts = [...new Set(rows.filter((r) => r.kind === "company").flatMap((r) => r.accountIds))].map((id) => byId.get(id)).filter((a): a is ItemAccount => !!a);
  return { items, accounts: companyAccounts };
}

function rowOf(c: Incoming, source: string, now: Date) {
  return {
    source,
    network: cleanText(c.network) || null,
    remoteId: fitKey(cleanText(c.remoteId)),
    url: cleanText(c.url),
    urlKey: c.urlKey ? fitKey(cleanText(c.urlKey)) : null,
    title: c.title ? cleanText(c.title).slice(0, TITLE_MAX) : null,
    words: c.words ? cleanText(c.words).slice(0, WORDS_MAX) : null,
    lang: cleanText(c.lang) || null,
    authorName: cleanText(c.author?.name),
    authorHandle: cleanText(c.author?.handle),
    authorUrl: cleanText(c.author?.url),
    authorKey: cleanText(c.author?.key) || null,
    outlet: cleanText(c.outlet),
    reach: reachOf(c.reach),
    publishedAt: c.publishedAt ?? null,
    heardAt: now,
  };
}

/** A Postgres integer, so no count can break a list ordered by it. */
const COUNT_MAX = 2_147_483_647;

/**
 * Only whole counts from 0, capped, so a remote server's odd number (1.5, 3e9) never reaches a query that orders by
 * it.
 */
export function reachOf(reach: Record<string, number> | null | undefined): Record<string, number> | null {
  if (!reach) return null;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(reach)) {
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || !Number.isInteger(v)) continue;
    out[k] = Math.min(v, COUNT_MAX);
  }
  return Object.keys(out).length ? out : null;
}

export async function storeHeard(db: DbOrTx, source: string, candidates: readonly Incoming[], now: Date = new Date(), threadUrl?: string): Promise<IntakeResult> {
  const result: IntakeResult = { stored: [], merged: [], skipped: { unmatched: 0, forgotten: 0, private: 0, own: 0, hidden: 0, duplicate: 0, folded: 0, failed: 0 }, stopped: false };
  if (!candidates.length) return result;
  const settings = await getListeningSettings(db);
  const [row] = source === "own" || source === AGENT_SOURCE.id ? [] : await db.select({ keepHours: listeningSources.keepHours }).from(listeningSources).where(eq(listeningSources.id, source)).limit(1);
  const linksOnly = source === AGENT_SOURCE.id || sourceOf(source)?.linksOnly;
  const limitHours = sourceHours(source, row?.keepHours);
  const { items, accounts } = await itemsFor(db, source);
  const toInbox = new Map(items.map((i) => [i.id, i.toInbox]));
  // The company's own and people's own: what they wrote is never a mention.
  const connected = await db.select({
    network: socialAccounts.network, remoteId: socialAccounts.remoteId, handle: socialAccounts.handle, server: socialAccounts.server,
    route: socialAccounts.route, config: socialAccounts.config, profileUrl: socialAccounts.profileUrl,
  }).from(socialAccounts).where(ne(socialAccounts.state, "disconnected"));
  const own = new Set(connected.map(authorKeyOfAccount));
  // A link can identify the account by handle alone, even when the connection has a stable network ID.
  if (linksOnly) for (const account of connected) {
    if (account.handle && account.network !== "mastodon") own.add(account.network + ":" + handleOf(account.handle).toLowerCase());
    const slug = account.network === "linkedin" && linkedinSlug(account.profileUrl);
    if (slug) own.add("linkedin:" + slug);
  }

  const dayStart = new Date(Math.floor(now.getTime() / DAY_MS) * DAY_MS);
  const counted = new Map<string, number>();
  const countFor = async (accountId: string | null): Promise<{ key: string; n: number }> => {
    const key = source === "own" ? `own:${accountId ?? ""}` : source;
    if (!counted.has(key)) {
      const [today] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(mentions)
        .where(and(eq(mentions.source, source), gte(mentions.heardAt, dayStart), source === "own" && accountId ? eq(mentions.accountId, accountId) : sql`true`));
      counted.set(key, Number(today?.n ?? 0));
    }
    return { key, n: counted.get(key)! };
  };

  for (const candidate of candidates) {
    try {
      // A message is a pointer only: never let a provider pass a preview or a name into matching or storage.
      const notice = isHeard(candidate) && candidate.kind === "message";
      if (notice && (source !== "own" || !candidate.accountId || !Object.values(MESSAGE_INBOXES).includes(candidate.url))) {
        result.skipped.private++;
        continue;
      }
      const c: Incoming = notice ? {
        kind: "message", accountId: candidate.accountId, network: candidate.network, url: candidate.url,
        remoteId: /^message:[a-z_]+:[a-f0-9]{64}$/.test(candidate.remoteId) ? candidate.remoteId
          : "message:" + createHash("sha256").update(JSON.stringify([candidate.accountId, candidate.remoteId])).digest("hex"),
        publishedAt: candidate.publishedAt,
      } : candidate;
      const heard = isHeard(c);
      if (c.visibility === "private" || c.visibility === "direct") {
        result.skipped.private++;
        continue;
      }
      const labels = c.labels ?? [];
      if (labels.some((l) => REDACTED.has(l)) || (!heard && (labels.includes(UNSEARCHABLE) || c.indexable === false))) {
        result.skipped.hidden++;
        continue;
      }
      const values = rowOf(c, source, now);
      const key = values.authorKey;
      // A provider's author on a network is the company's own account there too.
      const ownAs = cleanText(c.forgottenAs) || null;
      if ((key && own.has(key)) || (ownAs && own.has(ownAs))) {
        result.skipped.own++;
        continue;
      }
      let matches = notice ? [] : match(c, items);
      // A provider's mention with no words, that nothing it has matched, counts for the items it was set up for.
      if (!matches.length && !c.words && !c.title && c.forItems) {
        const on = new Set(items.map((i) => i.id));
        matches = c.forItems.ids.filter((id) => on.has(id)).map((id) => ({ item: id, term: c.forItems!.why }));
      }
      let kind: MentionKind = heard ? c.kind : "mention";
      let accountId: string | null = heard ? c.accountId : null;
      if (!heard && !linksOnly && values.network) {
        const named = namedAccount(c, accounts.filter((a) => a.network === values.network));
        if (named) {
          kind = "addressed";
          accountId = named;
        }
      }
      if (!threadUrl && kind === "mention" && !matches.length) {
        result.skipped.unmatched++;
        continue;
      }
      const count = await countFor(accountId);
      if (count.n >= DAILY_STORE_LIMIT) {
        result.stopped = true;
        continue;
      }
      const watchItemIds = [...new Set(matches.map((m) => m.item))];
      const inInbox = !!threadUrl || kind !== "mention" || watchItemIds.some((id) => toInbox.get(id) === "all");
      const keepMs = Math.min(keepingDays(settings.keepDays) * DAY_MS, ...(limitHours ? [limitHours * HOUR_MS] : []), ...(c.keepHours ? [c.keepHours * HOUR_MS] : []));
      const conversation = {
        kind,
        accountId,
        postId: heard ? (c.postId ?? null) : null,
        parent: heard ? cleanParent(c.parent) : threadUrl ? { remote_id: threadUrl, url: threadUrl } : null,
        threadRoot: heard ? cleanText(c.threadRoot) || null : null,
      };
      const outcome = await db.transaction(async (tx) => {
        if (key) {
          await lockAuthor(tx, key);
          if (await isForgotten(tx, key)) return "forgotten" as const;
        }
        const also = cleanText(c.forgottenAs) || null;
        if (also && also !== key && (await isForgotten(tx, also))) return "forgotten" as const;
        const id = newId("mnt");
        const inserted = await tx
          .insert(mentions)
          .values({
            id,
            ...values,
            ...(linksOnly ? { words: null, title: null, authorName: null, authorHandle: null, authorKey: null, authorUrl: null, outlet: null, reach: null } : {}),
            ...conversation,
            watchItemIds,
            matched: matches,
            inInbox,
            inboxAt: inInbox ? now : null,
            wordsUntil: new Date(now.getTime() + keepMs),
            nameUntil: c.nameHours ? new Date(now.getTime() + c.nameHours * HOUR_MS) : null,
          })
          .onConflictDoNothing()
          .returning({ id: mentions.id });
        if (inserted.length) return { stored: { id, kind, inInbox, watchItemIds } };
        return fold(tx, source, values, conversation, matches, inInbox, now);
      });
      if (outcome === "forgotten") result.skipped.forgotten++;
      else if (outcome === "duplicate") result.skipped.duplicate++;
      else if ("stored" in outcome) {
        counted.set(count.key, count.n + 1);
        result.stored.push(outcome.stored);
      } else {
        result.skipped.folded++;
        result.merged.push(outcome.merged);
      }
    } catch {
      // One candidate the database refuses is counted; the batch goes on.
      result.skipped.failed++;
    }
  }
  return result;
}

/**
 * Nothing new is a duplicate. A comment or an address on the company's own account makes a heard row the company's
 * conversation and puts it in the inbox.
 */
async function fold(
  tx: DbOrTx,
  source: string,
  values: ReturnType<typeof rowOf>,
  conversation: { kind: MentionKind; accountId: string | null; postId: string | null; parent: MentionParent | null; threadRoot: string | null },
  matches: ReadonlyArray<{ item: string; term: string }>,
  inInbox: boolean,
  now: Date,
): Promise<"duplicate" | { merged: Stored }> {
  const same = [and(eq(mentions.source, source), eq(mentions.remoteId, values.remoteId))];
  if (values.network) same.push(and(eq(mentions.network, values.network), eq(mentions.remoteId, values.remoteId)));
  if (values.urlKey) same.push(eq(mentions.urlKey, values.urlKey));
  const [have] = await tx.select().from(mentions).where(or(...same)).limit(1).for("update");
  if (!have || have.kind === "message" || conversation.kind === "message") return "duplicate";
  const set: Partial<typeof mentions.$inferInsert> = {};
  if (have.source !== source && !have.alsoOn.includes(source)) set.alsoOn = [...have.alsoOn, source];
  const newItems = [...new Set(matches.map((m) => m.item))].filter((id) => !have.watchItemIds.includes(id));
  if (newItems.length) {
    set.watchItemIds = [...have.watchItemIds, ...newItems];
    set.matched = [...have.matched, ...matches.filter((m) => newItems.includes(m.item))];
  }
  if (have.kind === "mention" && conversation.kind !== "mention") {
    set.kind = conversation.kind;
    set.accountId = conversation.accountId;
    if (conversation.postId) set.postId = conversation.postId;
    if (conversation.parent) set.parent = conversation.parent;
    if (conversation.threadRoot) set.threadRoot = conversation.threadRoot;
  }
  if (conversation.parent && !have.parent && !conversation.accountId) set.parent = conversation.parent;
  if (!have.inInbox && inInbox) {
    set.inInbox = true;
    set.inboxAt = now;
  }
  if (!Object.keys(set).length) return "duplicate";
  await tx.update(mentions).set(set).where(eq(mentions.id, have.id));
  return { merged: { id: have.id, kind: set.kind ?? have.kind, inInbox: set.inInbox ?? have.inInbox, watchItemIds: set.watchItemIds ?? have.watchItemIds } };
}
