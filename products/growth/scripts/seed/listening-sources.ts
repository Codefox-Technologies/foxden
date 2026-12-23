import { and, asc, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { listeningFeeds, listeningSources, mentions, watchItems } from "@/lib/db/schema";
import type { Mood } from "@/lib/db/schema/listening";
import { newId } from "@/lib/ids";
import { termText } from "@/lib/listening/match";
import { clearWords } from "@/lib/listening/recheck";
import { rollUpRange } from "@/lib/listening/rollup";
import type { SeedCtx } from "./ctx";

/**
 * The open sources' part of the demo (listening's DESIGN 13): Hacker News, the news and Bluesky on with recent reads,
 * Mastodon on with the practice server, two trade feeds; and about 420 mentions heard over 35 days across the sources
 * and the watch items, most with a mood as the AI's reading and nine set by a person, Northbay Storage's spike
 * yesterday (one day of its reading a sample), so share of voice, the trend and the moods draw. Mentions of the company
 * and its products were in the inbox and are done (the inbox's own open items are its part); rivals and topics are
 * counted only. Made by remote id, so a second run adds nothing. Every person, handle and outlet is made up.
 */

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** A small fixed sequence instead of chance, so every run of the demo draws the same month. */
function sequence(seed: number) {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return ((x >>> 0) % 10_000) / 10_000;
  };
}

type Source = "bluesky" | "mastodon" | "hacker_news" | "news" | "feeds";

const SAYS: Readonly<Record<string, Readonly<Record<"positive" | "neutral" | "negative" | "mixed", readonly string[]>>>> = {
  "Larkmoor Supply Co.": {
    positive: ["Larkmoor fitted our new bays in a day. Tidy job, no fuss.", "Shout out to Larkmoor for turning a quote round in an hour.", "The Larkmoor trade counter knows its stuff. Saved me a wasted trip."],
    neutral: ["Anyone know if Larkmoor deliver on Saturdays?", "Larkmoor have a new price book out for 2027.", "Looking at Larkmoor and two others for a mezzanine quote."],
    negative: ["Still waiting on Larkmoor to confirm an install date.", "Larkmoor's phone line was engaged all morning.", "Two bays from Larkmoor arrived with the wrong beam length."],
    mixed: ["Larkmoor's racking is solid but the lead time is long.", "Good kit from Larkmoor, slow paperwork."],
  },
  "Bay racking": {
    positive: ["The Larkmoor bay racking went up faster than the old shelving came down.", "Visited the Columbus showroom: the bay racking demo sold it."],
    neutral: ["Is the Larkmoor bay racking rated for 1,000 kg a level?", "Columbus showroom has the bay racking on show this month."],
    negative: ["Larkmoor bay racking beam clips are fiddly to fit."],
    mixed: ["Larkmoor bay racking: strong, but the uprights scratch easily."],
  },
  "Northbay Storage": {
    positive: ["Northbay Storage had our order out the same week.", "Northbay Storage shelving is cheap and does the job."],
    neutral: ["Northbay Storage is opening a depot up north.", "Comparing Northbay Storage and Larkmoor for a small unit."],
    negative: ["Northbay Storage recall: check your uprights' batch numbers.", "Northbay Storage uprights recalled. Ours are on the list."],
    mixed: ["Northbay Storage is fast but the finish is rough."],
  },
  RackRight: {
    positive: ["RackRight's online planner is genuinely useful.", "RackRight installer was in and out by lunch."],
    neutral: ["RackRight has a trade show stand this year.", "Does RackRight do cantilever racking?"],
    negative: ["RackRight quote expired before they called back."],
    mixed: ["RackRight is good value, the support less so."],
  },
  "Racking safety": {
    positive: ["Our annual racking inspection came back clean. #warehousesafety"],
    neutral: ["Reminder: a racking inspection every year is the rule of thumb. #warehousesafety", "What do you log after a racking inspection? #warehousesafety"],
    negative: ["Saw a bay loaded past its rating today. #warehousesafety", "A run of racking came down in a Dayton warehouse this morning. Nobody hurt, forty pallets on the floor. #warehousesafety"],
    mixed: ["Racking inspection done, two beams to replace. #warehousesafety"],
  },
};

const PEOPLE = ["maria-santos", "hana-sato", "dev-patel", "forklift-fan", "binwalker", "pallet-pete", "jo-kemp", "aisle-nine", "kit-osei", "lena-park", "ravi-n", "the-depot"];
/** Each made-up author's follower count, as Bluesky's and Mastodon's own answers carry them (fixed, so every run agrees). */
const FOLLOWERS: Readonly<Record<string, number>> = { "maria-santos": 1240, "hana-sato": 87, "dev-patel": 412, "forklift-fan": 2890, binwalker: 56, "pallet-pete": 731, "jo-kemp": 204, "aisle-nine": 9310, "kit-osei": 148, "lena-park": 63, "ravi-n": 1525, "the-depot": 18400 };
const OUTLETS = [
  { name: "Warehouse Weekly", domain: "warehouse-weekly.example" },
  { name: "Storage Trade", domain: "storage-trade.example" },
  { name: "Fitout Notes", domain: "fitout-notes.example" },
];

/** The day, counted back from today, the racking safety topic spiked. */
export const SAFETY_SPIKE_DAY = 13;

/** How many a day each item is heard, over the month (the two spikes apart). */
const PER_DAY: Readonly<Record<string, number>> = { "Larkmoor Supply Co.": 3.6, "Bay racking": 1.2, "Northbay Storage": 3.3, RackRight: 2.1, "Racking safety": 1.4 };

export async function seedListeningSources({ db, tamsin, now }: SeedCtx): Promise<void> {
  // The sources as the demo has them: on, read a few minutes ago, Mastodon reading the practice server.
  const read = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000);
  for (const [id, minutesAgo, found] of [["hacker_news", 4, 3], ["news", 11, 2], ["bluesky", 6, 4], ["mastodon", 9, 1], ["feeds", 17, 1]] as const) {
    await db
      .update(listeningSources)
      .set({ isOn: true, state: "ok", stateDetail: null, slowedUntil: null, lastReadAt: read(minutesAgo), lastFound: found, nextReadAt: read(minutesAgo - 15), ...(id === "mastodon" ? { config: { servers: ["social.larkmoor-supply.example"] } } : {}) })
      .where(eq(listeningSources.id, id));
  }
  for (const [title, url] of [
    ["Warehouse Weekly", "https://warehouse-weekly.example/feed"],
    ["Fitout Notes", "https://fitout-notes.example/atom.xml"],
  ] as const) {
    await db.insert(listeningFeeds).values({ id: newId("lfd"), url, title, state: "ok", lastReadAt: read(17), addedBy: tamsin.id, addedAt: new Date(now.getTime() - 40 * DAY_MS) }).onConflictDoNothing();
  }

  const items = await db.select().from(watchItems).where(inArray(watchItems.name, Object.keys(PER_DAY)));
  if (!items.length) return;
  const next = sequence(20261204);
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!;
  const moodOf = (): Mood => {
    const r = next();
    return r < 0.58 ? "positive" : r < 0.83 ? "neutral" : r < 0.95 ? "negative" : r < 0.985 ? "mixed" : "off_topic";
  };
  const sourceOf = (): Source => {
    const r = next();
    return r < 0.38 ? "bluesky" : r < 0.52 ? "mastodon" : r < 0.7 ? "hacker_news" : r < 0.88 ? "news" : "feeds";
  };

  const rows: Array<typeof mentions.$inferInsert> = [];
  let personSet = 0;
  const today = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  for (let day = 34; day >= 0; day--) {
    for (const item of items) {
      // A racking collapse in the trade press 13 days ago, and yesterday's Northbay recall.
      const spike = (item.name === "Northbay Storage" && day === 1) || (item.name === "Racking safety" && day === SAFETY_SPIKE_DAY);
      const n = spike ? 36 : Math.max(0, Math.round(PER_DAY[item.name]! * (0.5 + next())));
      for (let i = 0; i < n; i++) {
        const heard = spike ? new Date(today - day * DAY_MS + (9 + (i / 36) * 6) * HOUR_MS) : new Date(today - day * DAY_MS + Math.floor(next() * 24) * HOUR_MS + Math.floor(next() * 60) * 60_000);
        if (heard >= now) continue;
        const source: Source = spike ? pick(["news", "bluesky", "bluesky", "hacker_news"] as const) : sourceOf();
        let mood: Mood = spike ? (next() < 0.7 ? "negative" : "neutral") : moodOf();
        // Yesterday's Northbay reading was a sample: a share of the spike left unread.
        const sampledOut = spike && next() < 0.3;
        const says = SAYS[item.name]!;
        const words = pick(says[mood === "off_topic" ? "neutral" : mood]);
        const who = pick(PEOPLE);
        const key = `${item.name.toLowerCase().replace(/[^a-z]+/g, "-")}-${new Date(today - day * DAY_MS).toISOString().slice(0, 10)}-${i}`;
        const outlet = pick(OUTLETS);
        const byPerson = !sampledOut && personSet < 9 && day > 2 && next() < 0.04;
        if (byPerson) personSet++;
        const own = item.kind === "company" || item.kind === "product";
        const base = {
          id: newId("mnt"),
          source,
          watchItemIds: [item.id],
          matched: [{ item: item.id, term: item.terms[0] ? termText(item.terms[0]) : item.name }],
          heardAt: heard,
          publishedAt: new Date(heard.getTime() - 20 * 60_000),
          mood: sampledOut ? null : mood,
          moodBy: sampledOut ? null : byPerson ? ("person" as const) : ("ai" as const),
          moodAi: byPerson ? "positive" : null,
          moodSetBy: byPerson ? tamsin.id : null,
          moodAt: sampledOut ? null : new Date(heard.getTime() + 12 * 60_000),
          sampledOut,
          inInbox: own,
          inboxAt: own ? heard : null,
          status: own ? (next() < 0.9 ? ("done" as const) : ("dismissed" as const)) : ("open" as const),
          doneBy: own ? tamsin.id : null,
          doneAt: own ? new Date(heard.getTime() + 3 * HOUR_MS) : null,
          wordsUntil: new Date(heard.getTime() + 365 * DAY_MS),
        };
        if (source === "news" || source === "feeds") {
          const feed = outlet.name === "Storage Trade" ? OUTLETS[0]! : outlet;
          rows.push({
            ...base,
            kind: "mention",
            remoteId: source === "news" ? `${outlet.domain}/demo/${key}` : `${outlet.domain}:${key}`,
            url: `https://${outlet.domain}/demo/${key}`,
            urlKey: `${outlet.domain}/demo/${key}`,
            title: words.replace(/ #\w+$/, ""),
            words: source === "feeds" ? `${words.replace(/ #\w+$/, "")} More in this week's issue.` : null,
            outlet: source === "feeds" ? feed.name : outlet.domain,
            lang: "en",
          });
        } else if (source === "hacker_news") {
          rows.push({
            ...base,
            kind: "mention",
            remoteId: `demo-${key}`,
            url: `https://news.ycombinator.com/item?id=demo-${key}`,
            title: "Ask HN: Racking for a small warehouse?",
            words,
            authorName: who,
            authorHandle: who,
            authorUrl: `https://news.ycombinator.com/user?id=${who}`,
            authorKey: `hacker_news:${who}`,
            reach: { points: Math.floor(next() * 40) },
            lang: "en",
          });
        } else {
          const bluesky = source === "bluesky";
          const handle = bluesky ? `${who}.example` : `${who}@mastodon.example`;
          rows.push({
            ...base,
            kind: "mention",
            network: source,
            // A practice post's id, never an AT URI: Bluesky's hourly recheck asks the real Bluesky about every AT URI it
            // holds, and a made-up post is not there, so on a preview with a network the demo's Bluesky lost its words
            // and names within the day (the polish review's Must 4: 43 of the newest 100 mentions).
            remoteId: bluesky ? `practice:bluesky:${who}:${key}` : `https://mastodon.example/users/${who}/statuses/${key}`,
            url: bluesky ? `https://bsky.app/profile/${handle}/post/${key}` : `https://mastodon.example/@${who}/${key}`,
            words,
            authorName: who.split("-").map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" "),
            authorHandle: `@${handle}`,
            authorUrl: bluesky ? `https://bsky.app/profile/${handle}` : `https://mastodon.example/@${who}`,
            authorKey: bluesky ? `bluesky:did:plc:demo${who.replace(/-/g, "")}` : `mastodon:${who}@mastodon.example`,
            reach: { ...(bluesky ? { likes: Math.floor(next() * 12), reposts: Math.floor(next() * 3), replies: Math.floor(next() * 3) } : { favourites: Math.floor(next() * 8), boosts: Math.floor(next() * 3) }), followers: FOLLOWERS[who] ?? 100 },
            lang: "en",
          });
        }
      }
    }
  }
  for (let i = 0; i < rows.length; i += 200) await db.insert(mentions).values(rows.slice(i, i + 200)).onConflictDoNothing();
  // A handful whose writers deleted them, to show the rule: the recheck's own clearing (words, names and handles gone at
  // once, the row and its counts kept), a day after each was heard. Weeks old, so the newest rows all keep their words.
  const deleted = await db
    .select({ id: mentions.id, heardAt: mentions.heardAt })
    .from(mentions)
    .where(and(eq(mentions.source, "bluesky"), isNotNull(mentions.words), isNull(mentions.deletedAtSource), eq(mentions.inInbox, false), lt(mentions.heardAt, new Date(today - 20 * DAY_MS))))
    .orderBy(asc(mentions.heardAt), asc(mentions.id))
    .limit(DELETED_AT_SOURCE);
  const already = await db.select({ n: sql<number>`count(*)::int` }).from(mentions).where(isNotNull(mentions.deletedAtSource));
  if (!already[0]?.n) for (const m of deleted) await clearWords(db, [m.id], new Date(m.heardAt.getTime() + DAY_MS));
  await rollUpRange(db, new Date(today - 35 * DAY_MS), new Date(today + DAY_MS));
}

/** How many of the month's mentions were deleted by their writers (`clearWords`), to show the rule. */
export const DELETED_AT_SOURCE = 5;
