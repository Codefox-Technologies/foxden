import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { libraryImage, listImages } from "@/lib/design/images";
import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import { posts, postTargets } from "@/lib/db/schema";
import { listAccounts } from "@/lib/social/accounts";
import { calendarBetween } from "@/lib/social/calendar";
import { addDays, mondayOf } from "@/lib/social/calendar-days";
import { calendarFaces, faceKey } from "@/lib/social/calendar-faces";
import { listSeries } from "@/lib/social/series";
import { bestHourSamples } from "@/lib/social/best-hours.server";
import { postingTimesOf } from "@/lib/social/posting-times";
import { takenTimes } from "@/lib/social/queue";
import { QUEUE_LIMITS } from "@/lib/social/words";
import type { PostView } from "@/lib/social/posts";
import { accountFace, workspaceBrand } from "@/lib/settings/workspace";
import type { ComposerAccount, ComposerPlan, ComposerPost, ComposerQueue } from "./Composer";
import { signaturesOf } from "@/lib/social/signatures";
import { composerVideo } from "./video-shape";

/** Null before their first company post. */
export async function lastPostAccountIds(dbx: DbOrTx, user: Pick<User, "id">): Promise<string[] | null> {
  const [last] = await dbx.select({ accountIds: posts.accountIds }).from(posts).where(and(eq(posts.createdBy, user.id), isNull(posts.ownerId))).orderBy(desc(posts.createdAt), desc(posts.id)).limit(1);
  return last?.accountIds ?? null;
}

const PLAN_WEEKS = 5;
const RECENT = 20;

/** The suggested time is worked out in the browser, on the person's own clock. */
export async function composerData(dbx: DbOrTx, user: User): Promise<{
  accounts: ComposerAccount[];
  images: Array<ReturnType<typeof libraryImage>>;
  canBeOwn: boolean;
  series: Array<{ name: string; weekday: number | null }>;
  faces: { company: string | null; me: string | null };
  plan: ComposerPlan;
  queue: ComposerQueue;
}> {
  const today = new Date().toISOString().slice(0, 10);
  const from = new Date(`${mondayOf(today)}T00:00:00Z`);
  const to = new Date(`${addDays(mondayOf(today), 7 * PLAN_WEEKS)}T00:00:00Z`);
  const [accounts, images, series, face, planned, recent] = await Promise.all([
    listAccounts(dbx, user, { whose: "everyone" }),
    listImages(dbx),
    listSeries(dbx),
    accountFace({ email: user.email, name: user.name }).catch(() => null),
    calendarBetween(dbx, new Date(from.getTime() - 86_400_000), new Date(to.getTime() + 86_400_000), user),
    recentTimes(dbx, user),
  ]);
  const faces = await calendarFaces(dbx, user, planned.items);
  const offered = accounts
    .filter((a) => a.whose !== "someone")
    .map((a) => ({ id: a.id, network: a.network, networkLabel: a.networkLabel, kind: a.kind, handle: a.handle, displayName: a.displayName, whose: a.whose, canPost: a.canPost, words: a.words, sentence: a.sentence, limits: a.limits, practice: a.practice, signature: null as string | null, cannotComment: a.cannotComment, service: a.service, place: a.place, route: a.route }));
  const [queue, sigs] = await Promise.all([composerQueue(dbx, offered.map((a) => a.id)), signaturesOf(dbx, offered.map((a) => a.id))]);
  for (const a of offered) a.signature = sigs.get(a.id) ?? null;
  return {
    accounts: offered,
    images: images.map(libraryImage),
    canBeOwn: user.kind !== "agent" && offered.some((a) => a.whose === "mine"),
    series: series.map((s) => ({ name: s.name, weekday: s.weekday })),
    faces: { company: workspaceBrand()?.logoUrl ?? null, me: face?.image ?? null },
    plan: {
      items: planned.items.map((i) => ({ key: faceKey(i), kind: i.kind, title: i.title, at: i.at.toISOString(), picture: faces[faceKey(i)]?.picture ?? null, line: faces[faceKey(i)]?.line ?? null, subject: faces[faceKey(i)]?.subject ?? null })),
      recent,
    },
    queue,
  };
}

/**
 * The free times and the best hour are worked out in the browser, on the person's clock, with the same pure
 * functions the queue uses.
 */
export async function composerQueue(dbx: DbOrTx, ids: readonly string[]): Promise<ComposerQueue> {
  if (!ids.length) return { schedules: {}, taken: {}, samples: {} };
  const now = new Date();
  const [schedules, taken, samples] = await Promise.all([postingTimesOf(dbx, ids), takenTimes(dbx, ids, now, new Date(now.getTime() + QUEUE_LIMITS.horizonDays * 86_400_000)), bestHourSamples(dbx, ids)]);
  return {
    schedules: Object.fromEntries([...schedules].map(([id, s]) => [id, { zone: s.zone, times: s.times }])),
    taken: Object.fromEntries(Object.entries(taken).map(([id, ts]) => [id, ts.map((t) => t.toISOString())])),
    samples,
  };
}

/**
 * Most recent first. A post went when its first line was published, whatever time it was planned for; a
 * scheduled post is not counted.
 */
export async function recentTimes(dbx: DbOrTx, user: User): Promise<{ company: string[]; own: string[] }> {
  const went = sql<Date>`min(${postTargets.publishedAt})`;
  const read = (whose: ReturnType<typeof eq> | ReturnType<typeof isNull>) =>
    dbx
      .select({ at: went })
      .from(posts)
      .innerJoin(postTargets, eq(postTargets.postId, posts.id))
      .where(and(whose, inArray(posts.state, ["published", "partly_published"]), isNotNull(postTargets.publishedAt)))
      .groupBy(posts.id)
      .orderBy(desc(went))
      .limit(RECENT);
  const [company, own] = await Promise.all([read(isNull(posts.ownerId)), read(eq(posts.ownerId, user.id))]);
  const iso = (rows: Array<{ at: Date | string }>) => rows.map((r) => new Date(r.at).toISOString());
  return { company: iso(company), own: iso(own) };
}

export function composerPost(p: PostView): ComposerPost {
  return {
    id: p.id,
    version: p.version,
    whose: p.ownerId ? "me" : "company",
    name: p.name,
    text: p.text,
    versions: p.versions,
    link: p.link ? { url: p.link.url, title: p.link.title, description: p.link.description, card_image: p.link.card_image, fetch: p.link.fetch, short: !!p.link.short } : null,
    media: p.media,
    thread: p.thread,
    accountIds: p.accounts.map((a) => a.id),
    publishAt: p.publishAt?.toISOString() ?? null,
    series: p.series ? { name: p.series.name, weekday: p.series.weekday } : null,
    signatureOff: p.signatureOff,
    firstComment: p.firstComment,
    title: p.title,
    byHand: p.byHand,
    video: p.video && p.video.state === "ready" ? composerVideo(p.video) : null,
    document: p.document ? { id: p.document.id, name: p.document.name, bytes: p.document.bytes, pages: p.document.pages, sha256: p.document.sha256 } : null,
    networkOptions: p.networkOptions,
  };
}
