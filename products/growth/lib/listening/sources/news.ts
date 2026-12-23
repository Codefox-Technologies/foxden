import { HEAD } from "@/lib/brand/head";
import { SocialError } from "@/lib/social/errors";
import type { StoredTerm } from "@/lib/db/schema/listening";
import { urlKeyOf } from "../url-key";
import { INBOX_COPY } from "../inbox-words";
import { SOURCES_COPY, TRY_COPY } from "./words";
import { retryAt, sourceGet } from "./request";
import { cursorAfter, failedCursor, stopsTheRun, windowFor } from "./window";
import { defineSource } from "./types";
import type { Candidate, Cursor, ReadCtx, TermQuery } from "./types";

/**
 * GDELT answers no text: a news mention is a headline and a link, and every one says it was found through the GDELT
 * Project (its terms). GDELT asks for one request every 5 seconds, so a run asks for one item and the reader queues
 * the next (`gapMs`), never a sleep.
 */

const GDELT = "https://api.gdeltproject.org";
const DAY_MS = 86_400_000;
const FIRST_LOOK_MS = DAY_MS;
/** GDELT's largest answer. */
const PAGE = 250;

/** GDELT names a language in English words; the matcher reads ISO 639-1 codes. */
const LANGUAGES: Readonly<Record<string, string>> = {
  english: "en", german: "de", french: "fr", spanish: "es", italian: "it", dutch: "nl", portuguese: "pt", swedish: "sv",
  danish: "da", norwegian: "no", finnish: "fi", polish: "pl", czech: "cs", turkish: "tr", greek: "el", russian: "ru",
  ukrainian: "uk", arabic: "ar", hebrew: "he", persian: "fa", hindi: "hi", chinese: "zh", japanese: "ja", korean: "ko",
  indonesian: "id", malay: "ms", thai: "th", vietnamese: "vi", afrikaans: "af",
};

interface Article {
  url?: string;
  title?: string;
  seendate?: string;
  domain?: string;
  language?: string;
}

const quote = (s: string) => `"${s.replace(/"/g, "")}"`;

/** One item's search: its words and phrases joined with OR, each rule-out phrase taken away. Null when it has none GDELT can search. */
export function newsQuery(terms: readonly StoredTerm[], ruleOut: readonly string[]): string | null {
  const parts = terms.flatMap((t) => {
    if (t.t === "phrase") return [quote(t.v)];
    if (t.t === "word") return t.v.length >= 3 ? [/\s/.test(t.v) ? quote(t.v) : t.v] : [];
    // A web address is not asked: GDELT's `domain:` means "published by that site", not "names that site".
    return [];
  });
  if (!parts.length) return null;
  const any = parts.length > 1 ? `(${parts.join(" OR ")})` : parts[0]!;
  return [any, ...ruleOut.map((r) => `-${quote(r)}`)].join(" ");
}

/** `20261204T081500Z` from an answer, `20261204081500` in a request. */
export const gdeltTime = (d: Date): string => d.toISOString().replace(/[-:T]/g, "").slice(0, 14);
export function seenAt(raw: string | undefined): Date | null {
  const m = raw?.match(/^(\d{4})(\d{2})(\d{2})T?(\d{2})(\d{2})(\d{2})Z?$/);
  return m ? new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!)) : null;
}

export function candidateOfArticle(a: Article): Candidate | null {
  if (!a.url || !/^https?:\/\//i.test(a.url)) return null;
  const key = urlKeyOf(a.url);
  return {
    remoteId: key ?? a.url,
    url: a.url,
    urlKey: key,
    title: a.title?.trim() || null,
    words: null,
    lang: a.language ? (LANGUAGES[a.language.trim().toLowerCase()] ?? null) : null,
    outlet: a.domain ?? null,
    publishedAt: seenAt(a.seendate),
    links: [a.url],
  };
}

async function articles(ctx: ReadCtx, query: string, from: Date, max: number, before: Date | null = null): Promise<Article[]> {
  const params = new URLSearchParams({ query, mode: "artlist", format: "json", maxrecords: String(max), sort: "DateDesc", startdatetime: gdeltTime(from), ...(before ? { enddatetime: gdeltTime(before) } : {}) });
  const res = await sourceGet(`${GDELT}/api/v2/doc/doc?${params}`, { allow: [GDELT], now: ctx.now });
  const text = res.text().trim();
  // An empty answer is no articles; GDELT's "Please limit requests to one every 5 seconds" is words, not JSON.
  if (!text) return [];
  if (!text.startsWith("{")) {
    if (/limit requests/i.test(text)) throw new SocialError("rate_limited", text.slice(0, 200), retryAt(res.headers, ctx.now));
    throw new SocialError("transient", text.slice(0, 200));
  }
  return res.json<{ articles?: Article[] }>().articles ?? [];
}

const queryOfItem = (q: TermQuery) => newsQuery(q.terms ?? [q.term], q.ruleOut);

export const news = defineSource({
  id: "news",
  label: "News",
  covers: "News sites worldwide that the GDELT Project reads, within about 30 minutes.",
  cannot: `Paywalled stories' words, sites GDELT does not read, and any story's text: ${HEAD.name} keeps the headline and the link.`,
  terms: { url: "https://www.gdeltproject.org/about.html#termsofuse", read: "2026-12-04" },
  everyMinutes: 30,
  callsPerRun: 1,
  searches: ["word", "phrase", "domain"],
  queryBy: "item",
  gapMs: 5_000,
  searchesBack: true,
  headlineStays: true,
  credit: { words: SOURCES_COPY.gdeltCredit, url: SOURCES_COPY.gdeltUrl, compact: INBOX_COPY.viaGdelt, tryWords: TRY_COPY.gdelt },
  inboxLabel: "The news",
  coverage: "link",
  materialLocation: "in the news",
  needs: "nothing",
  sendsToAi: true,
  async read(ctx, terms) {
    const candidates: Candidate[] = [];
    const cursors: Record<string, Cursor> = {};
    let asked = 0;
    let failed = 0;
    let last: string | null = null;
    for (const q of terms) {
      const query = queryOfItem(q);
      if (!query) continue;
      if (!ctx.call()) break;
      asked++;
      const w = windowFor(q.cursor, ctx.now.getTime() - FIRST_LOOK_MS);
      try {
        const raw = await articles(ctx, query, new Date(w.from), PAGE, w.before === null ? null : new Date(w.before));
        const found = raw.map(candidateOfArticle).filter((c): c is Candidate => !!c);
        candidates.push(...found);
        const times = found.map((c) => c.publishedAt?.getTime()).filter((t): t is number => t !== undefined);
        // A full answer may leave older stories: the next pass reads below the oldest seen.
        cursors[q.key] = cursorAfter(q.cursor, w, { newest: times.length ? Math.max(...times) : null, oldest: times.length ? Math.min(...times) : null }, raw.length >= PAGE, (ms) => new Date(ms).toISOString());
      } catch (err) {
        if (stopsTheRun(err)) throw err;
        failed++;
        cursors[q.key] = failedCursor(q.cursor, err, ctx.now);
        last = String(cursors[q.key]!.error);
      }
    }
    return { candidates, cursors, failed: { asked, failed, last } };
  },
  async tryBack(ctx, terms) {
    const out: Candidate[] = [];
    for (const q of terms) {
      // No rule-out in a Try's query: the matcher takes them out, so "ruled out N" counts what each one removed.
      const query = newsQuery(q.terms ?? [q.term], []);
      if (!query || !ctx.call()) continue;
      out.push(...(await articles(ctx, query, new Date(ctx.now.getTime() - 7 * DAY_MS), 20)).map(candidateOfArticle).filter((c): c is Candidate => !!c));
    }
    return out;
  },
});
