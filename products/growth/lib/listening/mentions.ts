import { and, arrayContains, arrayOverlaps, desc, eq, gte, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { decodeCursor, encodeCursor } from "@codefox/shared/list/cursor.ts";
import type { DbOrTx } from "@/lib/db/client";
import { mentions, watchItems } from "@/lib/db/schema";
import type { Mood } from "@/lib/db/schema/listening";

/** The words, names and handles are there only while they are kept. */

export const MENTION_MOODS = ["positive", "neutral", "negative", "mixed", "off_topic"] as const satisfies readonly Mood[];
export const MENTIONS_PAGE = 50;
export const MENTIONS_MAX = 200;

export interface MentionFilter {
  from?: Date | null;
  to?: Date | null;
  watchItemId?: string | null;
  sources?: readonly string[];
  moods?: ReadonlyArray<Mood | "unread">;
  inInbox?: boolean | null;
  after?: string | null;
  limit?: number;
  order?: "newest" | "followers";
}

// Numeric, so an odd stored count never makes the order fail.
const FOLLOWERS = sql<number>`coalesce((${mentions.reach}->>'followers')::numeric, -1)`;

/** Only while the name is still kept and Settings, Listening does not show authors by name and handle only. */
export function followersOf(m: { reach: Record<string, number> | null; wordsUntil: Date; nameUntil: Date | null }, nameOnly: boolean, now: Date = new Date()): number | null {
  if (nameOnly || m.wordsUntil.getTime() <= now.getTime() || (m.nameUntil && m.nameUntil.getTime() <= now.getTime())) return null;
  const n = m.reach?.followers;
  return typeof n === "number" ? n : null;
}

export type MentionRow = typeof mentions.$inferSelect;

export async function listMentions(dbx: DbOrTx, f: MentionFilter = {}): Promise<{ rows: MentionRow[]; items: Map<string, string>; next: string | null } | "bad_cursor"> {
  const limit = Math.min(Math.max(1, Math.floor(Number.isFinite(f.limit) ? f.limit! : MENTIONS_PAGE)), MENTIONS_MAX);
  const where: SQL[] = [];
  if (f.from) where.push(gte(mentions.heardAt, f.from));
  if (f.to) where.push(lt(mentions.heardAt, f.to));
  if (f.watchItemId) where.push(arrayContains(mentions.watchItemIds, [f.watchItemId]));
  if (f.sources?.length) where.push(or(inArray(mentions.source, [...f.sources]), arrayOverlaps(mentions.alsoOn, [...f.sources]))!);
  if (f.moods?.length) {
    const named = f.moods.filter((m): m is Mood => m !== "unread");
    const parts: SQL[] = [];
    if (named.length) parts.push(inArray(mentions.mood, named));
    if (f.moods.includes("unread")) parts.push(sql`${mentions.mood} IS NULL`);
    where.push(or(...parts)!);
  }
  if (f.inInbox !== undefined && f.inInbox !== null) where.push(eq(mentions.inInbox, f.inInbox));
  if (f.after) {
    let at: ReturnType<typeof decodeCursor>;
    try {
      at = decodeCursor(f.after);
    } catch {
      return "bad_cursor";
    }
    if (at === "invalid" || !at || typeof at.k !== "string") return "bad_cursor";
    if (f.order === "followers") {
      // The followers ride in the cursor's id ("<followers>|<mention id>"), its time in k, as the shared cursor wants.
      const cut = at.id.indexOf("|");
      const n = Number(at.id.slice(0, cut));
      const id = at.id.slice(cut + 1);
      const t = Date.parse(at.k);
      if (cut < 1 || !Number.isFinite(n) || !id || !Number.isFinite(t)) return "bad_cursor";
      where.push(sql`(${FOLLOWERS}, ${mentions.heardAt}, ${mentions.id}) < (${n}, ${new Date(t).toISOString()}::timestamptz, ${id})`);
    } else {
      const t = Date.parse(at.k);
      if (!Number.isFinite(t)) return "bad_cursor";
      where.push(sql`(${mentions.heardAt}, ${mentions.id}) < (${new Date(t).toISOString()}::timestamptz, ${at.id})`);
    }
  }
  const rows = await dbx
    .select()
    .from(mentions)
    .where(where.length ? and(...where) : undefined)
    .orderBy(...(f.order === "followers" ? [desc(FOLLOWERS)] : []), desc(mentions.heardAt), desc(mentions.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const ids = [...new Set(page.flatMap((r) => r.watchItemIds))];
  const named = ids.length ? await dbx.select({ id: watchItems.id, name: watchItems.name }).from(watchItems).where(inArray(watchItems.id, ids)) : [];
  const last = page.at(-1);
  return { rows: page, items: new Map(named.map((n) => [n.id, n.name])), next: rows.length > limit && last ? encodeCursor({ k: last.heardAt, id: f.order === "followers" ? `${typeof last.reach?.followers === "number" ? last.reach.followers : -1}|${last.id}` : last.id }) : null };
}
