import { and, eq, inArray, sql } from "drizzle-orm";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";
import type { Refused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { listeningSources } from "@/lib/db/schema";
import { holdsPhrase, match, type MatchItem } from "./match";
import { isSocialError, redact } from "@/lib/social/errors";
import { queriesFor, setUpEnough, slotFree } from "./reading";
import { capWait, SLOW_DOWN_MS } from "./sources/request";
import { stopsTheRun } from "./sources/window";
import { OPEN_SOURCES, sourceOf } from "./sources";
import { clip } from "./sources/text";
import type { Candidate, ReadCtx } from "./sources/types";
import { TRY_COPY } from "./sources/words";
import { parseTerms, WATCH_LIMITS } from "./terms";

/**
 * Nothing found is kept. At most 6 a minute a person and 60 an hour an install, so a person typing cannot spend a
 * source's pace.
 */

export const TRY_LIMITS = { perPerson: { max: 6, windowMs: 60_000 }, perInstall: { max: 60, windowMs: 60 * 60_000 } } as const;
const SHOWN = 20;
const CALLS_PER_SOURCE = 25;
export const TRY_DEADLINE_MS = 30_000;

export interface TryMatch {
  source: string;
  label: string;
  url: string;
  title: string | null;
  words: string | null;
  author: string | null;
  outlet: string | null;
  publishedAt: Date | null;
  matched: string[];
  /** GDELT's terms ask for it wherever a story is shown. */
  credit?: { words: string; url: string };
}

export interface TryResult {
  sources: Array<{ id: string; label: string; answered: boolean }>;
  matches: TryMatch[];
  found: number;
  ruledOut: Array<{ phrase: string; n: number }>;
  /** They were asked a moment ago (the news' 5 seconds). */
  waited: string[];
  sentence: string;
}

const listWords = (labels: string[]) => (labels.length <= 1 ? (labels[0] ?? "") : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`);

export async function tryWatchTerms(
  db: Db,
  by: Pick<User, "id">,
  input: { terms?: unknown; rule_out?: unknown; languages?: unknown },
  now: Date = new Date(),
): Promise<Refused | TryResult> {
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const terms = parseTerms(strings(input.terms)).slice(0, WATCH_LIMITS.wordsPerItem);
  if (!terms.length) return { error: TRY_COPY.noTerms };
  const ruleOut = strings(input.rule_out).map((s) => s.trim()).filter(Boolean).slice(0, WATCH_LIMITS.ruleOuts);
  const languages = strings(input.languages).slice(0, 30);
  if (!rateLimit("listening.try.person", by.id, TRY_LIMITS.perPerson)) return { error: TRY_COPY.slow };
  if (!rateLimit("listening.try.install", "install", TRY_LIMITS.perInstall)) return { error: TRY_COPY.slowInstall };

  const item: MatchItem = { id: "try", terms, exclude: ruleOut.map((v) => ({ v })), languages };
  const loose: MatchItem = { ...item, exclude: [] };
  // A Try never asks a source that is off, or that asked to wait.
  const rows = await db.select().from(listeningSources).where(inArray(listeningSources.id, OPEN_SOURCES.map((s) => s.id)));
  const ready = new Map(rows.filter((r) => r.isOn && !(r.slowedUntil && r.slowedUntil > now)).map((r) => [r.id, r]));
  const sources = OPEN_SOURCES.filter((s) => s.searchesBack && s.tryBack && ready.has(s.id));
  const waited: string[] = [];

  const seen = new Set<string>();
  const kept: TryMatch[] = [];
  const ruled = new Map(ruleOut.map((r) => [r, 0]));
  const answered: TryResult["sources"] = [];
  const started = Date.now();
  for (const source of sources) {
    const row = ready.get(source.id);
    if (!row || !await setUpEnough(db, row)) continue;
    // A paced source shares one request slot with the reader: booked here, or left out of this Try.
    if (source.gapMs) {
      const booked = await db
        .update(listeningSources)
        .set({ cursors: sql`${listeningSources.cursors} || jsonb_build_object('__slot', ${now.toISOString()}::text)` })
        .where(and(eq(listeningSources.id, source.id), slotFree(now, source.gapMs)))
        .returning({ id: listeningSources.id });
      if (!booked.length) {
        waited.push(source.label);
        continue;
      }
    }
    let calls = 0;
    const ctx: ReadCtx = { db, now, deadline: new Date(now.getTime() + TRY_DEADLINE_MS), config: row.config, cursors: {}, call: () => Date.now() - started < TRY_DEADLINE_MS && calls++ < CALLS_PER_SOURCE };
    let found: Candidate[];
    try {
      found = await source.tryBack!(ctx, queriesFor(source, [{ id: item.id, terms, exclude: item.exclude }], {}));
      answered.push({ id: source.id, label: source.label, answered: true });
    } catch (err) {
      // A source that asks to slow down waits for the reader too.
      if (stopsTheRun(err) && isSocialError(err)) {
        const until = capWait(err.retryAfter && err.retryAfter > now ? err.retryAfter : new Date(now.getTime() + SLOW_DOWN_MS), now);
        await db.update(listeningSources).set({ state: "slowed", stateDetail: redact(err.detail), slowedUntil: until, nextReadAt: until }).where(eq(listeningSources.id, source.id));
      }
      answered.push({ id: source.id, label: source.label, answered: false });
      continue;
    }
    for (const c of found) {
      const key = c.urlKey ?? `${source.id}:${c.remoteId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const hit = match(c, [item]);
      if (!hit.length) {
        if (match(c, [loose]).length) {
          const text = [c.title ?? "", c.words ?? ""].join(" ");
          for (const r of ruleOut) if (holdsPhrase(text, r)) ruled.set(r, (ruled.get(r) ?? 0) + 1);
        }
        continue;
      }
      kept.push({
        source: source.id,
        label: source.label,
        url: c.url,
        title: c.title ?? null,
        words: c.words ? clip(c.words, 280) : null,
        author: c.author?.handle ?? c.author?.name ?? null,
        outlet: c.outlet ?? null,
        publishedAt: c.publishedAt ?? null,
        matched: hit.map((h) => h.term),
        ...(source.credit ? { credit: { words: source.credit.words, url: source.credit.url } } : {}),
      });
    }
  }
  kept.sort((a, b) => (b.publishedAt?.getTime() ?? 0) - (a.publishedAt?.getTime() ?? 0));
  const labels = listWords(answered.filter((a) => a.answered).map((a) => sourceOf(a.id)?.inboxLabel?.toLowerCase() ?? a.label));
  return {
    sources: answered,
    matches: kept.slice(0, SHOWN),
    found: kept.length,
    ruledOut: [...ruled].filter(([, n]) => n > 0).map(([phrase, n]) => ({ phrase, n })),
    waited,
    sentence: !sources.length ? TRY_COPY.noSources : !labels ? (waited.length && answered.length === 0 ? TRY_COPY.notNow(listWords(waited)) : TRY_COPY.noAnswer) : kept.length ? TRY_COPY.found(kept.length, labels) : TRY_COPY.none(labels),
  };
}
