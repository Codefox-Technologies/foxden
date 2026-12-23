import { and, desc, eq, inArray, lt, ne, sql } from "drizzle-orm";
import { writeAudit } from "@/lib/audit/write";
import type { Refused } from "@/lib/access/manage";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { posts, postStandouts, postTargets, socialSettings, users } from "@/lib/db/schema";
import type { StandoutAge } from "@/lib/db/schema/social";
import { tellPerson } from "@/lib/notifications/tell";
import { NETWORKS } from "./networks";
import type { FigureId, NetworkId } from "./networks/types";
import { usualOf } from "./usual";
import { STANDOUT_REFUSE } from "./words";

/**
 * Compared with the same account's earlier posts at the same age, on that network only: nothing is compared or added
 * across networks. Its author is told once per post per network. This only tells: nothing is posted or reposted.
 */

const HOUR = 3_600_000;
/** And how late a read may be and still count as that age's. */
export const AGES: ReadonlyArray<{ id: StandoutAge; after: number; late: number; words: string }> = [
  { id: "1h", after: HOUR, late: HOUR, words: "after an hour" },
  { id: "1d", after: 24 * HOUR, late: 6 * HOUR, words: "after a day" },
  { id: "7d", after: 7 * 24 * HOUR, late: 24 * HOUR, words: "after a week" },
  { id: "30d", after: 30 * 24 * HOUR, late: 72 * HOUR, words: "after a month" },
];
export const ageWords = (id: StandoutAge) => AGES.find((a) => a.id === id)!.words;

/** Before anything is said, and how many of the latest ones make the usual. */
export const LEAST_EARLIER = 5;
const MOST_EARLIER = 20;
/** Under this many, "three times its usual" is one or two people: not said. */
export const LEAST_VALUE = 5;
export const DEFAULT_TIMES = 2;
export const TIMES_MIN = 1.2;
export const TIMES_MAX = 20;

/** The age a read made `readAt` counts for, or null when it is too early or too late for any. */
export function ageOf(publishedAt: Date, readAt: Date): StandoutAge | null {
  const old = readAt.getTime() - publishedAt.getTime();
  return AGES.find((a) => old >= a.after && old <= a.after + a.late)?.id ?? null;
}

/** What people did in answer to it where the network counts that, else its leading figure. */
export function standoutFigure(network: NetworkId, figures: Record<string, number>): FigureId | null {
  const has = (f: FigureId) => figures[f] !== undefined;
  return (["reactions", "likes", "favourites"] as const).find(has) ?? NETWORKS[network].limits.figures.find(has) ?? null;
}

const figureWord = (network: NetworkId, figure: string) => (NETWORKS[network].figureWords[figure as FigureId]?.label ?? figure).toLowerCase();
/** Never rounded up past what it is. */
export const timesWords = (value: number, usual: number) => String(Math.floor((value / usual) * 10) / 10);
export const standoutLine = (s: { network: NetworkId; figure: string; age: StandoutAge; value: number; usual: number }) =>
  `${timesWords(s.value, s.usual)} times its usual ${figureWord(s.network, s.figure)} ${ageWords(s.age)}`;

/** 0 is off. */
export async function getStandoutTimes(dbx: DbOrTx): Promise<number> {
  const [row] = await dbx.select({ times: socialSettings.standoutTimes }).from(socialSettings).where(eq(socialSettings.id, "default")).limit(1);
  return row?.times ?? DEFAULT_TIMES;
}

export async function setStandoutTimes(db: Db, by: User, raw: unknown): Promise<Refused | { times: number }> {
  if (!canManage(by)) return { error: STANDOUT_REFUSE.manage };
  const times = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
  if (!(times === 0 || (times >= TIMES_MIN && times <= TIMES_MAX))) return { error: STANDOUT_REFUSE.times(TIMES_MIN, TIMES_MAX) };
  const kept = Math.round(times * 10) / 10;
  await db
    .insert(socialSettings)
    .values({ id: "default", standoutTimes: kept, updatedBy: by.id })
    .onConflictDoUpdate({ target: socialSettings.id, set: { standoutTimes: kept, updatedBy: by.id, updatedAt: new Date() } });
  await writeAudit(db, { actor: { type: "user", id: by.id }, action: "social.post_alerts_changed", targetType: "social_settings", targetId: "default", meta: { times: kept } });
  return { times: kept };
}

type Line = Pick<typeof postTargets.$inferSelect, "postId" | "accountId" | "network" | "publishedAt">;

/** The first read of an age only. */
export async function noteFigures(db: Db, line: Line, figures: Record<string, number>, readAt: Date): Promise<void> {
  if (!line.publishedAt) return;
  const age = ageOf(line.publishedAt, readAt);
  if (!age) return;
  const kept = await db
    .update(postTargets)
    .set({ figuresByAge: sql`${postTargets.figuresByAge} || jsonb_build_object(${age}::text, ${JSON.stringify(figures)}::jsonb)` })
    .where(and(eq(postTargets.postId, line.postId), eq(postTargets.accountId, line.accountId), sql`NOT (${postTargets.figuresByAge} ? ${age}::text)`))
    .returning({ id: postTargets.postId });
  if (!kept.length) return;

  const times = await getStandoutTimes(db);
  const network = line.network as NetworkId;
  const figure = standoutFigure(network, figures);
  if (!times || !figure || figures[figure]! < LEAST_VALUE) return;
  const at = sql<number | null>`(${postTargets.figuresByAge} -> ${age}::text ->> ${figure}::text)::float`;
  const earlier = await db
    .select({ n: at })
    .from(postTargets)
    .where(and(eq(postTargets.accountId, line.accountId), eq(postTargets.state, "published"), ne(postTargets.postId, line.postId), lt(postTargets.publishedAt, line.publishedAt), sql`${at} IS NOT NULL`))
    .orderBy(desc(postTargets.publishedAt))
    .limit(MOST_EARLIER);
  const usual = usualOf(earlier.map((e) => e.n!), LEAST_EARLIER);
  const value = figures[figure]!;
  // An account whose usual is nothing has no "times its usual".
  if (!usual || value < usual * times) return;

  await db.transaction(async (tx) => {
    const told = await tx
      .insert(postStandouts)
      .values({ postId: line.postId, network: line.network, accountId: line.accountId, age, figure, value, usual: Math.round(usual * 100) / 100, earlier: earlier.length, toldAt: readAt })
      .onConflictDoNothing()
      .returning({ id: postStandouts.postId });
    if (!told.length) return;
    const [post] = await tx.select({ name: posts.name, createdBy: posts.createdBy, ownerId: posts.ownerId, releasedBy: posts.releasedBy }).from(posts).where(eq(posts.id, line.postId)).limit(1);
    if (!post) return;
    await tellPerson(tx, await authorOf(tx, post), {
      topic: "heard",
      tone: "success",
      title: `Your ${NETWORKS[network].label} post has ${standoutLine({ network, figure, age, value, usual })}`,
      body: post.name,
      href: `/posts/${line.postId}`,
      groupKey: `post-standout:${line.postId}:${line.network}`,
    });
  });
}

async function authorOf(dbx: DbOrTx, post: { createdBy: string | null; ownerId: string | null; releasedBy: string | null }): Promise<string | null> {
  const ids = [post.createdBy, post.ownerId, post.releasedBy].filter((id): id is string => !!id);
  if (!ids.length) return null;
  const people = new Set((await dbx.select({ id: users.id }).from(users).where(and(inArray(users.id, ids), eq(users.kind, "person")))).map((u) => u.id));
  return ids.find((id) => people.has(id)) ?? null;
}

export interface Standout {
  accountId: string;
  network: NetworkId;
  age: StandoutAge;
  figure: string;
  value: number;
  usual: number;
  earlier: number;
}

export async function postStandoutsOf(dbx: DbOrTx, postId: string): Promise<Standout[]> {
  const rows = await dbx.select().from(postStandouts).where(eq(postStandouts.postId, postId)).orderBy(postStandouts.toldAt, postStandouts.network);
  return rows.map((r) => ({ accountId: r.accountId, network: r.network as NetworkId, age: r.age, figure: r.figure, value: r.value, usual: r.usual, earlier: r.earlier }));
}
