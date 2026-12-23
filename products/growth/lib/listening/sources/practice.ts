import { createHash } from "node:crypto";
import type { StoredTerm } from "@/lib/db/schema/listening";
import { PRACTICE_INSTALL_WORDS, practiceGuardOn } from "@/lib/practice-guard/guard";
import { SocialError } from "@/lib/social/errors";
import { urlKeyOf } from "../url-key";
import type { Feed } from "./feed-parse";
import { parseFeed } from "./feed-parse";
import type { Candidate, Cursor, ListeningSource, ReadCtx, TermQuery } from "./types";

/**
 * With `LISTENING_FAKE_DIR` set, every open source answers from the practice set here and nothing asks a real host.
 * The set is fixed and keyed by the day, so a read today and a read tomorrow agree and nothing is heard twice.
 * Writers are made up, on reserved `.example` names. Each ask is counted (`PRACTICE_SOURCE_CALLS`), so a test proves
 * no transport was asked.
 */

/** Not through the parsed environment, so a source asked where no environment is whole still answers. */
export const practiceListening = (): boolean => Boolean(process.env.LISTENING_FAKE_DIR?.trim());

export const PRACTICE_SOURCES_OFF = `${PRACTICE_INSTALL_WORDS} This source reads nothing until the practice sources are on.`;

export const PRACTICE_SOURCE_CALLS: Array<{ source: string; op: "read" | "try" | "gone" | "feed"; n: number }> = [];

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
export const PRACTICE_DELETED_AFTER_MS = 6 * HOUR_MS;
const FIRST_LOOK_MS = DAY_MS;
/** A source that was off a month does not flood. */
const LONGEST_LOOK_MS = 3 * DAY_MS;

const hash = (s: string): number => createHash("sha256").update(s).digest().readUInt32BE(0);
const hex = (s: string): string => createHash("sha256").update(s).digest("hex").slice(0, 4);

const WRITERS = ["Lotte Verhoeven", "Juno Abernathy", "Sefa Mbatha", "Tobias Solberg", "Priyanka Valcourt", "Dara Marchetti", "Oskar Strachan", "Mira Oyelaran", "Anouk Penhale"] as const;
const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-");

const SOCIAL = [
  "Has anyone ordered from {t} lately? Weighing it up for a second site.",
  "Good experience with {t} this week: the order came a day early.",
  "Still waiting to hear back from {t} about a delivery date. Anyone else?",
  "Anyone compared {t} with the other suppliers? Prices look close.",
  "Saw {t} at the trade show. Sturdy kit and decent people.",
  "Our {t} order arrived with a bent upright. Support sorted it quickly, to be fair.",
  "Is {t} worth it for a small unit, or overkill?",
  "Would recommend {t} to anyone fitting out a stockroom.",
] as const;
const HN = [
  "We moved our stockroom planning to {t} last year; the layout tool is the best part.",
  "Anyone here running a small warehouse with {t}? Curious how it holds up.",
  "{t} came up in our last fit-out too. Delivery was the weak spot, the kit was fine.",
] as const;
const NEWS = [
  "{t} opens a new distribution centre as fit-outs pick up",
  "Trade body names {t} among suppliers to watch next year",
  "{t} reports a busy quarter for racking and shelving",
] as const;
const OUTLETS = [
  { name: "Warehouse Weekly", host: "warehouse-weekly.example" },
  { name: "Fit-out Notes", host: "fitout-notes.example" },
  { name: "Storage Trade Review", host: "storage-trade.example" },
] as const;

const CHANCE: Record<string, number> = { bluesky: 60, mastodon: 40, hacker_news: 20, news: 25, reddit: 30, social_search: 30, external_reviews: 30 };

function termWords(t: StoredTerm): string {
  if (t.t === "hashtag") return `#${t.v.replace(/^#/u, "")}`;
  if (t.t === "handle") return `@${t.v.replace(/^@/u, "")}`;
  return t.v;
}

/** Its day and minute, so the recheck knows from the id alone whether and when it goes. */
const KEY = /^p(\d{8})t(\d{4})([0-9a-f]{4})$/;
const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10).replace(/-/g, "");

/** Null for any id not of the practice set. */
export function deletedAt(remoteId: string): Date | null {
  const key = remoteId.split(/[:/]/).at(-1) ?? "";
  const m = KEY.exec(key);
  if (!m || hash(`deleted|${key}`) % 12 !== 0) return null;
  const [, d, hm] = m;
  const at = Date.UTC(Number(d!.slice(0, 4)), Number(d!.slice(4, 6)) - 1, Number(d!.slice(6, 8)), Number(hm!.slice(0, 2)), Number(hm!.slice(2, 4)));
  return new Date(at + PRACTICE_DELETED_AFTER_MS);
}

function writtenOn(source: string, q: TermQuery, day: number): Candidate[] {
  const terms = q.terms?.length ? q.terms : [q.term];
  const words = termWords(terms[0]!);
  const seed = hash(`${source}|${q.key}|${day}`);
  const n = seed % 100 < (CHANCE[source] ?? 0) ? 1 + (seed % 7 === 0 ? 1 : 0) : 0;
  const out: Candidate[] = [];
  for (let i = 0; i < n; i++) {
    const h = hash(`${source}|${q.key}|${day}|${i}`);
    const minute = 7 * 60 + (h % (14 * 60));
    const at = day + minute * 60_000;
    const hm = `${String(Math.floor(minute / 60)).padStart(2, "0")}${String(minute % 60).padStart(2, "0")}`;
    const key = `p${dayOf(day)}t${hm}${hex(`${source}|${q.key}|${i}`)}`;
    const writer = WRITERS[h % WRITERS.length]!;
    const who = slug(writer);
    const fill = (template: string) => template.replace("{t}", words);
    const links = terms[0]!.t === "domain" ? [`https://${terms[0]!.v}/`] : [];
    const tags = terms[0]!.t === "hashtag" ? [terms[0]!.v.replace(/^#/u, "")] : [];
    if (source === "bluesky") {
      out.push({ remoteId: `practice:bluesky:${who}:${key}`, url: `https://bsky.app/profile/${who}.example/post/${key}`, words: fill(SOCIAL[h % SOCIAL.length]!), lang: "en", network: "bluesky", author: { name: writer, handle: `${who}.example`, url: `https://bsky.app/profile/${who}.example`, key: `bluesky:did:plc:practice-${who}` }, publishedAt: new Date(at), reach: { likes: h % 30, reposts: h % 4, replies: h % 3 }, links, tags });
    } else if (source === "mastodon") {
      out.push({ remoteId: `practice:mastodon:${who}:${key}`, url: `https://mastodon.example/@${who}/${key}`, words: fill(SOCIAL[(h >>> 3) % SOCIAL.length]!), lang: "en", network: "mastodon", author: { name: writer, handle: `${who}@mastodon.example`, url: `https://mastodon.example/@${who}`, key: `mastodon:${who}@mastodon.example` }, publishedAt: new Date(at), reach: { favourites: h % 20, reblogs: h % 3 }, links, tags, visibility: "public", indexable: true });
    } else if (source === "reddit") {
      out.push({ remoteId: `practice:reddit:${key}`, url: `https://practice.invalid/reddit/${key}`, words: fill(SOCIAL[(h >>> 5) % SOCIAL.length]!), lang: "en", network: "reddit", author: { name: who, handle: who, url: null, key: `reddit:${who}` }, publishedAt: new Date(at), reach: { score: h % 40 }, links, tags });
    } else if (source === "hacker_news") {
      out.push({ remoteId: `practice:hn:${key}`, url: `https://practice.invalid/hacker-news/${key}`, urlKey: null, title: `Ask HN: How do you plan a small warehouse?`, words: fill(HN[h % HN.length]!), lang: "en", network: null, author: { name: who, handle: who, url: null, key: `hacker_news:${who}` }, publishedAt: new Date(at), reach: { points: 2 + (h % 40) }, links });
    } else if (source === "social_search" || source === "external_reviews") {
      const url = "https://practice.invalid/" + source + "/" + key;
      out.push({ remoteId: key, url, urlKey: urlKeyOf(url), words: fill(SOCIAL[h % SOCIAL.length]!), publishedAt: new Date(at), links, tags });
    } else if (source === "news") {
      const outlet = OUTLETS[h % OUTLETS.length]!;
      const url = `https://${outlet.host}/stories/${key}`;
      const title = fill(NEWS[h % NEWS.length]!);
      out.push({ remoteId: urlKeyOf(url) ?? url, url, urlKey: urlKeyOf(url), title, words: `${title}. The trade's news, read by the practice source.`, lang: "en", outlet: outlet.host, publishedAt: new Date(at), links });
    }
  }
  return out;
}

function writtenBetween(source: string, q: TermQuery, from: number, to: number): Candidate[] {
  const out: Candidate[] = [];
  for (let day = Math.floor(from / DAY_MS) * DAY_MS; day <= to; day += DAY_MS) {
    for (const c of writtenOn(source, q, day)) {
      const at = c.publishedAt!.getTime();
      if (at > from && at <= to) out.push(c);
    }
  }
  return out;
}

const sinceOf = (cursor: Cursor | null, now: number): number => {
  const since = cursor?.since ? Date.parse(cursor.since) : NaN;
  return Math.max(Number.isFinite(since) ? since : now - FIRST_LOOK_MS, now - LONGEST_LOOK_MS);
};

async function practiceRead(id: string, ctx: ReadCtx, terms: readonly TermQuery[]) {
  const now = ctx.now.getTime();
  const candidates: Candidate[] = [];
  const cursors: Record<string, Cursor> = {};
  let asked = 0;
  for (const q of terms) {
    if (!ctx.call()) break;
    asked++;
    const since = sinceOf(q.cursor, now);
    const found = writtenBetween(id, q, since, now);
    candidates.push(...found);
    cursors[q.key] = { ...(q.cursor ?? {}), since: new Date(found.length ? found.at(-1)!.publishedAt!.getTime() : Math.max(since, now - FIRST_LOOK_MS)).toISOString() };
  }
  PRACTICE_SOURCE_CALLS.push({ source: id, op: "read", n: asked });
  return { candidates, cursors };
}

/** Feeds keep their own read: it asks `fetchFeed`, which answers a practice feed. */
export function practised(real: ListeningSource): ListeningSource {
  if (real.id === "feeds") return real;
  // Read through to the real source, so a change to one (a test's `callsPerRun`) is the practised one's too.
  return Object.assign(Object.create(real) as ListeningSource, {
    read: (ctx: ReadCtx, terms: readonly TermQuery[]) => (practiceListening() ? practiceRead(real.id, ctx, terms) : practiceGuardOn() ? Promise.reject(new SocialError("refused", PRACTICE_SOURCES_OFF)) : real.read(ctx, terms)),
    ...(real.tryBack
      ? {
          tryBack: async (ctx: ReadCtx, terms: readonly TermQuery[]) => {
            if (!practiceListening()) return real.tryBack!(ctx, terms);
            PRACTICE_SOURCE_CALLS.push({ source: real.id, op: "try", n: terms.length });
            const now = ctx.now.getTime();
            return terms.flatMap((q) => writtenBetween(real.id, q, now - 7 * DAY_MS, now).slice(-20));
          },
        }
      : {}),
    ...(real.gone
      ? {
          gone: async (ctx: ReadCtx, remoteIds: readonly string[]) => {
            if (!practiceListening()) return real.gone!(ctx, remoteIds);
            PRACTICE_SOURCE_CALLS.push({ source: real.id, op: "gone", n: remoteIds.length });
            const gone = new Set(remoteIds.filter((id) => {
              const at = deletedAt(id);
              return at !== null && at.getTime() <= ctx.now.getTime();
            }));
            return { gone, asked: [...remoteIds] };
          },
        }
      : {}),
  });
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const FEED_STORIES = [
  "Racking inspections: what the new guidance asks of small sites",
  "Mezzanine floors are back in fashion as rents rise",
  "Five ways to win back floor space before the busy season",
  "Pallet prices ease for the first time this year",
  "What a good fit-out plan looks like, from the people who build them",
  "Shelving for cold stores: the questions to ask first",
  "Small warehouses are buying more second-hand kit",
] as const;

/** Tagged with the day, so a conditional read of the same day is answered unchanged. */
export function practiceFeed(url: string, now: Date, conditional: { etag?: string | null } = {}): { unchanged: true } | { unchanged: false; feed: Feed | null; text: string; etag: string; lastModified: string } {
  PRACTICE_SOURCE_CALLS.push({ source: "feeds", op: "feed", n: 1 });
  const host = (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return "practice.invalid";
    }
  })();
  const etag = `"practice-${dayOf(now.getTime())}"`;
  if (conditional.etag === etag) return { unchanged: true };
  const title = host.split(".")[0]!.split("-").map((w) => (w ? w[0]!.toUpperCase() + w.slice(1) : w)).join(" ");
  const items: string[] = [];
  const today = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  for (let day = today; day > today - 14 * DAY_MS; day -= DAY_MS) {
    const h = hash(`feed|${host}|${day}`);
    if (h % 100 >= 70) continue;
    const at = day + (6 * 60 + (h % (10 * 60))) * 60_000;
    if (at > now.getTime()) continue;
    const story = FEED_STORIES[h % FEED_STORIES.length]!;
    const link = `https://${host}/stories/p${dayOf(day)}${hex(`feed|${host}|${day}`)}`;
    items.push(`<item><title>${xml(story)}</title><link>${xml(link)}</link><guid>${xml(link)}</guid><pubDate>${new Date(at).toUTCString()}</pubDate><description>${xml(`${story}. From ${title}, read by the practice source.`)}</description></item>`);
  }
  const text = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${xml(title)}</title><link>https://${xml(host)}/</link><language>en</language>${items.join("")}</channel></rss>`;
  return { unchanged: false, feed: parseFeed(text, now), text, etag, lastModified: now.toUTCString() };
}
