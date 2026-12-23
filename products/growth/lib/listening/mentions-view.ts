import { inArray, isNotNull } from "drizzle-orm";
import { headlineStays, termsBound } from "./keeping";
import type { DbOrTx } from "@/lib/db/client";
import { listeningSources, users } from "@/lib/db/schema";
import type { Mood } from "@/lib/db/schema/listening";
import { sourceLabelOf, whoOf } from "./inbox";
import { MOOD_WORDS, NOT_READ } from "./inbox-words";
import { followersOf, MENTION_MOODS, type MentionFilter, type MentionRow } from "./mentions";
import { sourceCredit } from "./source-policy";

/**
 * Words, names and handles the keeping rules took are left out at read time. The CSV never carries the words or the
 * author.
 */

export const MENTION_PERIODS = ["7", "30", "90"] as const;
const DAY_MS = 86_400_000;

export function mentionsFilterOf(q: Record<string, string | undefined>, now: Date = new Date()): { filter: MentionFilter; period: string } {
  const period = (MENTION_PERIODS as readonly string[]).includes(q.period ?? "") ? q.period! : "30";
  const list = (v: string | undefined) => (v ? v.split(",").map((x) => x.trim()).filter(Boolean) : undefined);
  const moods = list(q.mood)?.filter((m): m is Mood | "unread" => ([...MENTION_MOODS, "unread"] as string[]).includes(m));
  const from = q.from && !Number.isNaN(Date.parse(q.from)) ? new Date(q.from) : new Date(now.getTime() - Number(period) * DAY_MS);
  return {
    period,
    filter: {
      from,
      watchItemId: q.watch || null,
      sources: list(q.source),
      moods: moods?.length ? moods : undefined,
      inInbox: q.inbox === "yes" ? true : q.inbox === "no" ? false : null,
      after: q.cursor || null,
    },
  };
}

export interface MentionLine {
  id: string;
  heardAt: Date;
  source: string;
  network: string | null;
  sourceLabel: string;
  author: string;
  outlet: string | null;
  followers: number | null;
  wordsUntil: Date;
  title: string | null;
  words: string | null;
  watchItems: Array<{ id: string; name: string }>;
  intent: string | null;
  mood: Mood | null;
  moodBy: "ai" | "person" | null;
  inInbox: boolean;
  url: string;
  credit?: import("./sources/types").ListeningSource["credit"];
}

/** Words, names and handles past their keeping time are not drawn, whatever the sweep has done. */
export function mentionLine(m: MentionRow, items: ReadonlyMap<string, string>, now: Date = new Date(), nameOnly = false): MentionLine {
  const words = m.wordsUntil.getTime() > now.getTime();
  const name = words && (!m.nameUntil || m.nameUntil.getTime() > now.getTime());
  return {
    id: m.id,
    heardAt: m.heardAt,
    source: m.source,
    network: m.network,
    sourceLabel: sourceLabelOf(m.source, m.network),
    author: whoOf({ authorName: name ? m.authorName : null, authorHandle: name ? m.authorHandle : null, network: m.network, source: m.source }),
    outlet: m.outlet ?? null,
    followers: followersOf(m, nameOnly, now),
    wordsUntil: m.wordsUntil,
    title: headlineStays(m.source) || words ? m.title : null,
    words: words ? m.words : null,
    watchItems: m.watchItemIds.map((id) => ({ id, name: items.get(id) ?? "A watch item" })),
    intent: m.intent,
    mood: (m.mood as Mood | null) ?? null,
    moodBy: m.moodBy,
    inInbox: m.inInbox,
    url: m.url,
    credit: sourceCredit(m.source, m.alsoOn),
  };
}

/** A formula's lead character is made inert. */
const cell = (v: string): string => {
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** Never the words or the author. */
export async function mentionsCsv(
  dbx: DbOrTx,
  rows: readonly MentionRow[],
  items: ReadonlyMap<string, string>,
  opts: { leaveOutWho?: boolean; now?: Date } = {},
): Promise<string> {
  const setters = [...new Set(rows.map((r) => r.moodSetBy).filter((x): x is string => !!x))];
  const names = setters.length ? new Map((await dbx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, setters))).map((u) => [u.id, u.name])) : new Map<string, string>();
  const now = opts.now ?? new Date();
  // Unless the workspace switch leaves them out; never for a source whose own terms set a keeping rule, and never past
  // their keeping time.
  const bound = opts.leaveOutWho ? new Set<string>() : new Set((await dbx.select({ id: listeningSources.id }).from(listeningSources).where(isNotNull(listeningSources.keepHours))).map((s) => s.id));
  const who = (r: MentionRow): string[] => {
    if (opts.leaveOutWho) return [];
    if (bound.has(r.source) || termsBound(r, null)) return ["", "", ""];
    const line = mentionLine(r, items, now);
    const named = line.words !== null && (!r.nameUntil || r.nameUntil.getTime() > now.getTime());
    return [named ? (r.authorName ?? "") : "", named ? (r.authorHandle ?? "") : "", [line.title, line.words].filter(Boolean).join(" ")];
  };
  const head = ["heard_at", "source", ...(opts.leaveOutWho ? [] : ["author", "handle", "words"]), "watch_items", "mood", "mood_set_by", "in_inbox", "address", "credit"];
  const creditOf = (r: MentionRow) => {
    const credit = sourceCredit(r.source, r.alsoOn);
    return credit ? `${credit.words}, ${credit.url}` : "";
  };
  const lines = rows.map((r) =>
    [
      r.heardAt.toISOString(),
      sourceLabelOf(r.source, r.network),
      ...who(r),
      r.watchItemIds.map((id) => items.get(id) ?? "").filter(Boolean).join("; "),
      r.mood ? MOOD_WORDS[r.mood as Mood] : NOT_READ,
      r.mood ? (r.moodBy === "ai" ? "the AI" : ((r.moodSetBy ? names.get(r.moodSetBy) : null) ?? "a person")) : "",
      r.inInbox ? "yes" : "no",
      r.url,
      creditOf(r),
    ]
      .map(cell)
      .join(","),
  );
  return `${[head.join(","), ...lines].join("\r\n")}\r\n`;
}
