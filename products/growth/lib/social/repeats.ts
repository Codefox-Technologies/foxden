import { randomBytes } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { postRepeats, posts, postTargets } from "@/lib/db/schema";
import type { RepeatEvery } from "@/lib/db/schema/social";
import { newId } from "@/lib/ids";
import type { Via } from "@/lib/outward/hold";
import { isZone, zoneDate } from "@/lib/time/zones";
import { postRight } from "./hold";
import { checkPost, getPost, type PostRow, type PostView } from "./posts";
import { commitAsk, commitRelease, holdOf, postWordsStop, RELEASE_REFUSE } from "./release";
import { POST_LIMITS, POST_REFUSE } from "./words";

/**
 * All released (or asked for) by the person's one press at set-up. Afterwards a change to one takes only that one
 * back to draft. Nothing ever makes a new post each cycle.
 */

export { REPEAT_EVERY, REPEAT_LIMITS, REPEAT_REFUSE, repeatDates } from "./repeats-dates";
import { REPEAT_REFUSE, repeatDates } from "./repeats-dates";

const two = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${y}-${two(m)}-${two(d)}`;

export interface RepeatView {
  id: string;
  every: RepeatEvery;
  times: number;
  index: number;
  stoppedAt: Date | null;
  posts: Array<{ id: string; index: number; at: Date | null; state: PostRow["state"]; name: string }>;
}

export async function repeatOf(dbx: DbOrTx, p: Pick<PostRow, "repeatId" | "repeatIndex">): Promise<RepeatView | null> {
  if (!p.repeatId) return null;
  const [set] = await dbx.select().from(postRepeats).where(eq(postRepeats.id, p.repeatId)).limit(1);
  if (!set) return null;
  const rows = await dbx.select({ id: posts.id, index: posts.repeatIndex, at: posts.publishAt, askedFor: posts.askedFor, state: posts.state, name: posts.name }).from(posts).where(eq(posts.repeatId, set.id)).orderBy(asc(posts.repeatIndex));
  return { id: set.id, every: set.every, times: set.times, index: p.repeatIndex ?? 0, stoppedAt: set.stoppedAt, posts: rows.map((r) => ({ id: r.id, index: r.index ?? 0, at: r.state === "waiting" ? (r.askedFor ?? r.at) : r.at, state: r.state, name: r.name })) };
}

export async function repeatsOf(dbx: DbOrTx, ids: readonly string[]): Promise<Map<string, { index: number; times: number }>> {
  if (!ids.length) return new Map();
  const rows = await dbx.select({ id: posts.id, index: posts.repeatIndex, times: postRepeats.times }).from(posts).innerJoin(postRepeats, eq(postRepeats.id, posts.repeatId)).where(inArray(posts.id, [...ids]));
  return new Map(rows.map((r) => [r.id, { index: r.index ?? 0, times: r.times }]));
}

/** Null when the original cannot be read. */
async function copyCard(key: string): Promise<string | null> {
  const { getObject, putObject } = await import("@/lib/storage");
  try {
    const bytes = await getObject(key);
    const fresh = `cards/${randomBytes(16).toString("hex")}.jpg`;
    await putObject(fresh, Buffer.from(bytes));
    return fresh;
  } catch {
    return null;
  }
}

const copyName = (name: string, k: number, n: number) => `${name} (repeat ${k} of ${n})`.slice(0, POST_LIMITS.name);

/** By the caller's one right (`postRight`); each copy asks for its own date. */
export async function repeatPost(
  db: Db,
  by: User,
  postId: string,
  input: { every: unknown; times: unknown; firstAt: unknown; zone?: unknown; via: Via; version?: number; note?: unknown },
  now: Date = new Date(),
): Promise<Refused | { repeatId: string; posts: Array<{ id: string; at: Date; state: PostRow["state"] }>; waits: boolean }> {
  const view = await getPost(db, by, postId);
  if (!view) return { error: POST_REFUSE.notFound };
  if (view.state !== "draft") return { error: REPEAT_REFUSE.draft };
  if (input.version !== undefined && input.version !== view.version) return { error: REPEAT_REFUSE.changed };
  const right = await postRight(db, by, holdOf(view), input.via);
  if (typeof right === "object") return right;
  const zone = input.zone === undefined || input.zone === null || input.zone === "" ? "UTC" : input.zone;
  if (!isZone(zone)) return { error: REPEAT_REFUSE.zone };
  const first = typeof input.firstAt === "string" ? new Date(input.firstAt) : input.firstAt instanceof Date ? input.firstAt : null;
  if (!first || Number.isNaN(first.getTime()) || first.getTime() <= now.getTime() + 60_000) return { error: REPEAT_REFUSE.first };
  const wall = zoneDate(first, zone);
  const dates = repeatDates({ every: input.every as RepeatEvery, times: Number(input.times), firstDay: ymd(wall.year, wall.month, wall.day), time: `${two(wall.hour)}:${two(wall.minute)}`, zone, seriesWeekday: view.series?.weekday ?? null, now });
  if ("error" in dates) return dates;
  const note = right === "ask" && typeof input.note === "string" && input.note.trim() ? input.note.trim() : null;
  if (note && note.length > POST_LIMITS.note) return { error: RELEASE_REFUSE.noteLong };
  const { stop } = checkPost(view);
  if (stop) return { error: stop };
  const words = await postWordsStop(db, view);
  if (words) return { error: words };
  const n = dates.length;

  // Deleting a post removes its card picture's object, so each copy gets its own. They are written before the
  // transaction (no storage write inside it) and removed if it does not commit; the version check under the lock holds
  // the card they were copied from.
  const cards = view.link?.card_image ? await Promise.all(Array.from({ length: n - 1 }, () => copyCard(view.link!.card_image!))) : [];
  const dropCards = async () => {
    const { deleteObject } = await import("@/lib/storage");
    await Promise.all(cards.filter((c): c is string => !!c).map((c) => deleteObject(c).catch(() => {})));
  };
  const setUp = () =>
    db.transaction(async (tx) => {
    const [locked] = await tx.select().from(posts).where(eq(posts.id, postId)).for("update").limit(1);
    if (!locked || locked.state !== "draft" || locked.version !== view.version) return { error: REPEAT_REFUSE.changed };
    const repeatId = newId("prp");
    await tx.insert(postRepeats).values({ id: repeatId, every: input.every as RepeatEvery, times: n, madeBy: by.id, madeAt: now });
    await tx.update(posts).set({ repeatId, repeatIndex: 1, publishAt: dates[0], updatedAt: now }).where(eq(posts.id, postId));
    const made: Array<{ id: string; at: Date; state: PostRow["state"] }> = [];
    for (let k = 1; k <= n; k++) {
      let copy: PostView = view;
      if (k > 1) {
        const id = newId("pst");
        const name = copyName(view.name, k, n);
        const link = locked.link?.card_image ? { ...locked.link, card_image: cards[k - 2] ?? null } : locked.link;
        await tx.insert(posts).values({
          id,
          name,
          nameMade: locked.nameMade,
          ownerId: locked.ownerId,
          text: locked.text,
          title: locked.title,
          byHand: locked.byHand,
          versions: locked.versions,
          link,
          media: locked.media,
          thread: locked.thread,
          // The copy's own row holds the library's video, so it is never deleted under the copy.
          video: locked.video,
          document: locked.document,
          networkOptions: locked.networkOptions,
          accountIds: view.accounts.map((a) => a.id),
          publishAt: dates[k - 1],
          seriesId: locked.seriesId,
          signatureOff: locked.signatureOff,
          firstComment: locked.firstComment,
          repeatId,
          repeatIndex: k,
          createdBy: by.id,
          updatedBy: by.id,
          preparedByAgent: by.kind === "agent",
          createdAt: now,
          updatedAt: now,
        });
        copy = { ...view, id, name, version: 1, link, targets: [], comments: [] };
      }
      const at = dates[k - 1]!;
      const row =
        right === "release"
          ? await commitRelease(tx, copy, by, at, input.via, now)
          : await commitAsk(tx, copy, by, at, [`Repeat ${k} of ${n}.`, note].filter(Boolean).join(" "), now);
      made.push({ id: row.id, at, state: row.state });
    }
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "post.repeated", targetType: "post", targetId: postId, meta: { every: input.every as string, times: n, ...(right === "ask" ? { asked: true } : {}) } });
    return { repeatId, posts: made, waits: right === "ask" };
  });
  let done: Awaited<ReturnType<typeof setUp>>;
  try {
    done = await setUp();
  } catch (err) {
    await dropCards();
    throw err;
  }
  if ("error" in done) await dropCards();
  return done;
}

/** Never held: whoever may edit the post, an assistant too. Copies already gone are untouched. */
export async function stopRepeats(db: Db, by: User, postId: string, now: Date = new Date()): Promise<Refused | { stopped: number }> {
  const post = await getPost(db, by, postId);
  if (!post) return { error: POST_REFUSE.notFound };
  const [row] = await db.select({ repeatId: posts.repeatId }).from(posts).where(eq(posts.id, postId)).limit(1);
  if (!row?.repeatId) return { error: REPEAT_REFUSE.stopNone };
  const repeatId = row.repeatId;
  return db.transaction(async (tx) => {
    const rest = await tx.select({ id: posts.id }).from(posts).where(and(eq(posts.repeatId, repeatId), inArray(posts.state, ["scheduled", "waiting"]))).for("update");
    for (const p of rest) {
      await tx.delete(postTargets).where(and(eq(postTargets.postId, p.id), eq(postTargets.attempts, 0)));
      await tx
        .update(posts)
        .set({ state: "draft", frozen: null, frozenVersion: null, askedBy: null, askedAt: null, askedFor: null, askNote: null, askedVersion: null, askedFrom: null, inQueue: false, updatedBy: by.id, updatedAt: now })
        .where(eq(posts.id, p.id));
    }
    await tx.update(postRepeats).set({ stoppedBy: by.id, stoppedAt: now }).where(eq(postRepeats.id, repeatId));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "post.repeats_stopped", targetType: "post", targetId: postId, meta: { count: rest.length } });
    return { stopped: rest.length };
  });
}
