import { and, eq, inArray, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { notAgreedIn } from "@/lib/feedback/check";
import { WORDS_GATE } from "@/lib/feedback/words";
import { firstComments, posts, postTargets } from "@/lib/db/schema";
import { enqueueJob } from "@/lib/jobs/service";
import type { Via } from "@/lib/outward/hold";
import { networksWords, postItem } from "@/lib/outward/sources/post";
import type { CalendarItem, CalendarMove } from "@/lib/outward/types";
import { DECIDER_REFUSE, postRight } from "./hold";
import { mintTid } from "./networks/bluesky.server";
import { partsUp, threadOf } from "./thread";
import { tellAnswer, tellAsked } from "./notify";
import { noteTheAsk, noteTheSendBack } from "./notes";
import { askPrint, checkPost, decides, getPost, goesByHand, postRow, type PostRow, type PostView } from "./posts";
import { placeholdersIn } from "@/lib/studio/placeholders";
import { PLACEHOLDER_WORDS } from "@/lib/studio/words";
import { POST_LIMITS, POST_REFUSE, TIME_HOW } from "./words";

/**
 * The one way a post leaves its draft. A release freezes each target's rendition, makes one target per account with
 * its own retry key, and queues the publish; an ask queues nothing. Every release from a screen carries the version
 * the screen drew, and every release of an ask the version that was asked for. Nothing here talks to a network.
 */

const NOW_WINDOW_MS = 60_000;
const MAX_AHEAD_MS = 366 * 86_400_000;
const CHANGED = "Someone changed this post a moment ago. Look at it again, then publish it.";

export const RELEASE_REFUSE = {
  alreadyAsked: "This post already waits for a person. A change to it sends it back to draft.",
  onItsPage: "This post waits for a person: release it or send it back on its page.",
  gone: "This post has already gone out. To post it again, duplicate it.",
  publishing: "This post is going out now.",
  notWaiting: "This post is not waiting for anyone. Look at it again.",
  askedChanged: "This post, or what is asked for it, changed after you looked. Look at it again.",
  reason: "Say why it goes back, in a sentence the asker can act on.",
  reasonLong: `Keep the reason under ${POST_LIMITS.reason} characters.`,
  noteLong: "Keep the note under 1,000 characters.",
  nothingAgain: "Nothing of this post is left to publish again: every account has it, or is not known yet.",
  onlyScheduled: "Only a scheduled post comes off the schedule.",
  onlyDraftOrScheduled: "Only a draft or a scheduled post moves.",
  notUnknown: "That account's line is not \"not known\": there is nothing to say about it.",
} as const;

/** Null for now, or an instant at least a minute and at most a year ahead. */
export function whenOf(raw: unknown, now: Date): Refused | Date | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const at = raw instanceof Date ? raw : typeof raw === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(raw.trim()) ? new Date(raw.trim()) : null;
  if (!at || Number.isNaN(at.getTime())) return { error: TIME_HOW };
  if (at.getTime() < now.getTime() - NOW_WINDOW_MS) return { error: POST_REFUSE.timePassed };
  if (at.getTime() - now.getTime() > MAX_AHEAD_MS) return { error: "Schedule it at most a year ahead." };
  return at.getTime() - now.getTime() > NOW_WINDOW_MS ? at : null;
}

function noteOf(raw: unknown): Refused | string | null {
  const note = typeof raw === "string" ? raw.trim() : "";
  if (!note) return null;
  return note.length > POST_LIMITS.note ? { error: RELEASE_REFUSE.noteLong } : note;
}

/** A line posted by hand sends nothing, so it is no network's here. */
const networksOf = (p: PostView) => p.accounts.filter((a) => !goesByHand(p, a)).map((a) => a.network);

/** The same wherever the post is let go (a release, a repeat, the queue). */
export const holdOf = (p: PostView) => ({ ownerId: p.ownerId, networks: networksOf(p), byHandOnly: p.accounts.length > 0 && p.accounts.every((a) => goesByHand(p, a)) });

type Worded = Pick<PostView, "text" | "versions"> & Partial<Pick<PostView, "signatures" | "signatureOff" | "accounts" | "firstComment" | "link">> & { thread?: ReadonlyArray<{ text: string }> };
export const postTexts = (p: Worded): string[] => [
  p.text,
  ...(p.thread ?? []).map((x) => x.text),
  ...Object.values(p.versions).map((v) => v?.text ?? ""),
  ...(p.accounts && p.signatures ? p.accounts.map((a) => (p.signatureOff?.includes(a.id) ? "" : (p.signatures![a.id] ?? ""))) : []),
  p.firstComment?.text ?? "",
  ...Object.values(p.firstComment?.versions ?? {}).map((v) => v?.text ?? ""),
];

/**
 * The words of a testimonial not agreed, six or more in a row, as an email's and a page's check reads them, and a
 * placeholder left in it.
 */
export async function postWordsStop(dbx: DbOrTx, p: Worded): Promise<string | null> {
  const [hit] = await notAgreedIn(dbx, postTexts(p));
  if (hit) return hit.archived ? WORDS_GATE.looseArchived("post", hit.who) : WORDS_GATE.loosePost(hit.who);
  // In any network's words.
  const found = placeholdersIn(postTexts(p).join("\n"));
  if (found.length) return PLACEHOLDER_WORDS.post(found);
  // A short link that is not live stops it too.
  const { shortLinkStop } = await import("./shorten");
  return shortLinkStop(dbx, p);
}

/**
 * A scheduled post is taken off the schedule (never held) and goes again only once a person schedules it; one waiting
 * is refused at its release until edited. An erase takes a waiting one back to a draft too, since nothing could tell
 * its words apart once the testimonials are gone.
 */
export async function postsHolding(tx: Tx, holds: (texts: string[]) => boolean, now: Date, opts: { erase?: boolean } = {}): Promise<{ unscheduled: string[]; waiting: string[]; drafted: string[] }> {
  const rows = await tx
    .select({ id: posts.id, name: posts.name, state: posts.state, text: posts.text, versions: posts.versions, thread: posts.thread })
    .from(posts)
    .where(inArray(posts.state, ["scheduled", "waiting"]))
    .for("update");
  const out = { unscheduled: [] as string[], waiting: [] as string[], drafted: [] as string[] };
  for (const p of rows) {
    if (!holds(postTexts(p))) continue;
    if (p.state === "waiting" && !opts.erase) {
      out.waiting.push(p.name);
      continue;
    }
    if (p.state === "waiting") {
      await tx.delete(postTargets).where(and(eq(postTargets.postId, p.id), eq(postTargets.attempts, 0)));
      await tx
        .update(posts)
        .set({ state: "draft", frozen: null, frozenVersion: null, askedBy: null, askedAt: null, askedFor: null, askNote: null, askedVersion: null, askedFrom: null, inQueue: false, updatedAt: now })
        .where(eq(posts.id, p.id));
      await writeAudit(tx, { actor: { type: "system" }, action: "post.unscheduled", targetType: "post", targetId: p.id, meta: { reason: "words_erased" } });
      out.drafted.push(p.name);
      continue;
    }
    await tx.delete(postTargets).where(and(eq(postTargets.postId, p.id), eq(postTargets.attempts, 0)));
    await tx.update(posts).set({ state: "draft", frozen: null, frozenVersion: null, inQueue: false, updatedAt: now }).where(eq(posts.id, p.id));
    await writeAudit(tx, { actor: { type: "system" }, action: "post.unscheduled", targetType: "post", targetId: p.id, meta: { reason: "words_withdrawn" } });
    out.unscheduled.push(p.name);
  }
  return out;
}

/** Minted at release: a Bluesky record key (ours, so the post exists at most once), else the pair. */
const keyFor = (postId: string, account: { id: string; network: string }) => (account.network === "bluesky" ? mintTid() : `${postId}:${account.id}:${Date.now().toString(36)}`);

/** One per post per time, so the release and the minute's sweep queue it once. */
export const publishKey = (id: string, at: Date): string => `post.publish:${id}:${at.toISOString()}`;

/** What was checked is what goes. */
function frozenOf(view: PostView) {
  const { targets } = checkPost(view);
  return Object.fromEntries(targets.map((t) => [t.account.id, t.rendered.rendition]));
}

/** On the locked post. The queue releases with it inside its accounts' locks. */
export async function commitRelease(tx: Tx, view: PostView, by: User, at: Date | null, via: Via, now: Date, extra: Partial<typeof posts.$inferInsert> = {}, entry: { action?: string } = {}): Promise<PostRow> {
  const frozen = frozenOf(view);
  await tx.delete(postTargets).where(and(eq(postTargets.postId, view.id), eq(postTargets.attempts, 0), inArray(postTargets.state, ["queued", "skipped"])));
  const go = at ?? now;
  // A line posted by hand is 'manual' from the start: nothing is sent.
  await tx.insert(postTargets).values(view.accounts.map((a, position) => ({ postId: view.id, accountId: a.id, position, network: a.network, key: keyFor(view.id, a), nextAttemptAt: go, ...(goesByHand(view, a) ? { route: "manual" as const } : {}) })));
  // Its first comment included: its person copies it from the line.
  await mintComments(tx, view.id, view.accounts.filter((a) => !goesByHand(view, a)), (extra.frozen ?? frozen) as Record<string, { comment?: { text: string } | null }>);
  const agent = by.kind === "agent";
  const [row] = await tx
    .update(posts)
    .set({
      state: at ? "scheduled" : "publishing",
      publishAt: at ?? view.publishAt,
      frozen,
      frozenVersion: view.version,
      releasedBy: by.id,
      releasedAt: now,
      releasedVia: via,
      releasedByAgent: agent,
      ...(agent ? { preparedByAgent: true } : {}),
      askedBy: null,
      askedAt: null,
      askedFor: null,
      askNote: null,
      askedVersion: null,
      askedFrom: null,
      sentBackBy: null,
      sentBackAt: null,
      sentBackReason: null,
      finishedAt: null,
      inQueue: false,
      ...extra,
      updatedAt: now,
    })
    .where(eq(posts.id, view.id))
    .returning();
  await enqueueJob(tx, "post.publish", { postId: view.id }, { runAt: go, idempotencyKey: publishKey(view.id, go) });
  const meta = { targets: view.accounts.length, ...(agent ? { by_agent: true } : {}), ...(extra.approvedBy ? { approved: true } : {}) };
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: entry.action ?? (at ? "post.scheduled" : "post.released"), targetType: "post", targetId: view.id, meta: at ? { ...meta, at: at.toISOString() } : meta });
  return row!;
}

/** On the locked post; nothing is queued, and a scheduled post's own targets wait unclaimed. */
export async function commitAsk(
  tx: Tx,
  view: PostView,
  by: User,
  at: Date | null,
  note: string | null,
  now: Date,
  opts: { again?: boolean; inQueue?: boolean; action?: string } = {},
): Promise<PostRow> {
  const [row] = await tx
    .update(posts)
    .set({
      state: "waiting",
      askedBy: by.id,
      askedAt: now,
      askedFor: at,
      askNote: note,
      askedVersion: view.version,
      askedFrom: view.state,
      inQueue: opts.inQueue ?? false,
      // Frozen with the ask, so what the asker saw is what the decider releases: a signature changed while it waits changes
      // nothing that goes. Publishing again keeps what it froze before.
      ...(opts.again ? {} : { frozen: frozenOf(view), frozenVersion: view.version }),
      ...(by.kind === "agent" ? { preparedByAgent: true } : {}),
      sentBackBy: null,
      sentBackAt: null,
      sentBackReason: null,
      updatedAt: now,
    })
    .where(eq(posts.id, view.id))
    .returning();
  const targets = opts.again ? view.targets.filter((t) => t.state === "failed").length : view.accounts.length;
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: opts.action ?? "post.asked", targetType: "post", targetId: view.id, meta: { targets, ...(at ? { at: at.toISOString() } : {}), ...(opts.again ? { again: true } : {}) } });
  await tellAsked(tx, row!, by.name || "An assistant");
  await noteTheAsk(tx, view.id, by, note, now);
  return row!;
}

/** A Bluesky record key, else the post, the account and the moment. */
const commentKey = (postId: string, account: { id: string; network: string }) => (account.network === "bluesky" ? mintTid() : `${postId}:${account.id}:c:${Date.now().toString(36)}`);

/**
 * One per target whose frozen rendition has a comment, waiting for its post; through the posting service it travels
 * in the create call itself (`with_post`).
 */
async function mintComments(tx: Tx, postId: string, accounts: ReadonlyArray<{ id: string; network: string; route?: string }>, frozen: Record<string, { comment?: { text: string } | null }>): Promise<void> {
  for (const a of accounts) {
    if (!frozen[a.id]?.comment) continue;
    const fresh = { state: (a.route === "service" ? "with_post" : "after_post") as "with_post" | "after_post", key: commentKey(postId, a), stage: {}, attempts: 0, firstAttemptAt: null, leaseUntil: null, nextAttemptAt: null, inDoubt: false, remoteId: null, remoteUrl: null, sentAt: null, failure: null, failureDetail: null };
    await tx.insert(firstComments).values({ postId, accountId: a.id, ...fresh }).onConflictDoUpdate({ target: [firstComments.postId, firstComments.accountId], set: fresh });
  }
}

/** The parts of its thread that are up, so it starts at the first that is not. */
const keptStage = (stage: Record<string, unknown> = {}) => (partsUp(stage) ? { thread: { total: threadOf(stage).total, sent: threadOf(stage).sent } } : {});

/** Only the targets that did not go, under fresh keys. */
async function commitAgain(tx: Tx, view: PostView, by: User, via: Via, now: Date, extra: Partial<typeof posts.$inferInsert> = {}): Promise<Refused | PostRow> {
  const failed = view.targets.filter((t) => t.state === "failed");
  if (!failed.length) return { error: RELEASE_REFUSE.nothingAgain };
  const stages = new Map((await tx.select({ a: postTargets.accountId, stage: postTargets.stage }).from(postTargets).where(eq(postTargets.postId, view.id))).map((r) => [r.a, r.stage]));
  for (const t of failed) {
    const account = view.accounts.find((a) => a.id === t.accountId) ?? { id: t.accountId, network: t.network };
    // A target that failed was refused before the network took it: its old key protects nothing.
    await tx
      .update(postTargets)
      // Refused before anything was taken: it may go through the service chosen now.
      .set({ state: "queued", key: keyFor(view.id, account), attempts: 0, stage: keptStage(stages.get(t.accountId)), route: null, service: null, firstAttemptAt: null, leaseUntil: null, inDoubt: false, nextAttemptAt: now, failure: null, failureDetail: null })
      .where(and(eq(postTargets.postId, view.id), eq(postTargets.accountId, t.accountId), eq(postTargets.state, "failed")));
  }
  // Under fresh keys.
  await mintComments(tx, view.id, failed.map((t) => view.accounts.find((a) => a.id === t.accountId) ?? { id: t.accountId, network: t.network }), (view.frozen ?? {}) as Record<string, { comment?: { text: string } | null }>);
  const agent = by.kind === "agent";
  const [row] = await tx
    .update(posts)
    .set({ state: "publishing", finishedAt: null, releasedBy: by.id, releasedAt: now, releasedVia: via, releasedByAgent: agent, askedBy: null, askedAt: null, askedFor: null, askNote: null, askedVersion: null, askedFrom: null, ...extra, updatedAt: now })
    .where(eq(posts.id, view.id))
    .returning();
  await enqueueJob(tx, "post.publish", { postId: view.id }, { runAt: now, idempotencyKey: `post.publish:${view.id}:again:${now.toISOString()}` });
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "post.released", targetType: "post", targetId: view.id, meta: { targets: failed.length, again: true, ...(agent ? { by_agent: true } : {}) } });
  return row!;
}

/** A post published in part publishes again to its targets that did not go, only. */
export async function releasePost(db: Db, by: User, id: string, input: { at?: unknown; version?: number; note?: unknown; via: Via; again?: boolean }, now: Date = new Date()): Promise<Refused | PostRow> {
  const view = await getPost(db, by, id);
  if (!view) return { error: POST_REFUSE.notFound };
  const right = await postRight(db, by, holdOf(view), input.via);
  if (typeof right === "object") return right;
  if (view.state === "waiting") return { error: right === "ask" ? RELEASE_REFUSE.alreadyAsked : RELEASE_REFUSE.onItsPage };
  if (view.state === "publishing") return { error: RELEASE_REFUSE.publishing };
  if (view.state === "published") return { error: RELEASE_REFUSE.gone };
  const again = view.state === "partly_published" || view.state === "failed";
  if (input.again && !again) return { error: RELEASE_REFUSE.nothingAgain };
  if (again && !view.targets.some((t) => t.state === "failed")) return { error: RELEASE_REFUSE.nothingAgain };
  const at = again ? null : whenOf(input.at, now);
  if (at && "error" in at) return at;
  if (input.version !== undefined && input.version !== view.version) return { error: CHANGED };
  const note = right === "ask" ? noteOf(input.note) : null;
  if (note && typeof note === "object") return note;
  if (!again) {
    const { stop } = checkPost(view);
    if (stop) return { error: stop };
  } else {
    const retried = { ...view, accounts: view.accounts.filter((a) => view.targets.some((t) => t.accountId === a.id && t.state === "failed")) };
    const { stop } = checkPost(retried);
    if (stop) return { error: stop };
  }
  const words = await postWordsStop(db, view);
  if (words) return { error: words };

  return db.transaction(async (tx) => {
    const [locked] = await tx.select().from(posts).where(eq(posts.id, id)).for("update").limit(1);
    if (!locked || locked.state !== view.state || locked.version !== view.version || locked.updatedAt.getTime() !== view.updatedAt.getTime()) return { error: CHANGED };
    if (right === "release") return again ? commitAgain(tx, view, by, input.via, now) : commitRelease(tx, view, by, at, input.via, now);
    return commitAsk(tx, view, by, at, note as string | null, now, { again });
  });
}

/** Only whoever decides it, on its page; only the version that was asked for. A time that has passed is now. */
export async function releaseWaitingPost(db: Db, by: User, id: string, input: { at?: unknown; asAsked?: boolean; version?: number; asked?: string; atShown?: unknown }, now: Date = new Date()): Promise<Refused | PostRow> {
  const view = await getPost(db, by, id);
  if (!view) return { error: POST_REFUSE.notFound };
  if (!decides(by, view)) return { error: view.ownerId ? DECIDER_REFUSE.own : DECIDER_REFUSE.company };
  if (view.state !== "waiting") return { error: RELEASE_REFUSE.notWaiting };
  if (input.version !== undefined && input.version !== view.askedVersion) return { error: RELEASE_REFUSE.askedChanged };
  if (view.askedVersion !== view.version) return { error: RELEASE_REFUSE.askedChanged };
  // Its time and note too, not only the words: another ask may have come since.
  if (input.asked !== undefined && input.asked !== askPrint(view)) return { error: RELEASE_REFUSE.askedChanged };
  const asked = view.askedFor && view.askedFor.getTime() - now.getTime() > NOW_WINDOW_MS ? view.askedFor : null;
  const asAsked = input.asAsked !== false && input.at === undefined;
  // A queued ask whose time passed goes at the next free posting time, worked out again inside the accounts' locks and
  // refused when it is not the time the screen named.
  const requeue = asAsked && view.inQueue && !asked;
  const at = asAsked ? asked : whenOf(input.at, now);
  if (at && "error" in at) return at;
  const again = view.targets.some((t) => t.state === "published" || t.state === "failed" || t.state === "unknown");
  if (!again) {
    const { stop } = checkPost(view);
    if (stop) return { error: stop };
  }
  const words = await postWordsStop(db, view);
  if (words) return { error: words };
  return db.transaction(async (tx) => {
    const [locked] = await tx.select().from(posts).where(and(eq(posts.id, id), eq(posts.state, "waiting"))).for("update").limit(1);
    if (!locked || locked.version !== view.version || locked.updatedAt.getTime() !== view.updatedAt.getTime()) return { error: "Someone changed this post a moment ago. Look at it again, then release it." };
    // When the ask froze this version: what the person read is what goes.
    const frozenAsked = locked.frozen && locked.frozenVersion === view.version && view.accounts.every((a) => a.id in (locked.frozen as Record<string, unknown>)) ? { frozen: locked.frozen } : {};
    const extra = { approvedBy: by.id, approvedAt: now, inQueue: asAsked && view.inQueue, ...frozenAsked };
    let when = at;
    if (requeue && !again) {
      const { lockPostingTimes, queueMoved, queueTimeFor } = await import("./queue");
      await lockPostingTimes(tx, view.accounts.map((a) => a.id));
      const next = await queueTimeFor(tx, view, now);
      if ("error" in next) return next;
      const shown = input.atShown ? new Date(String(input.atShown)).getTime() : NaN;
      if (shown !== next.at.getTime()) return { error: queueMoved(next.at, next.zone) };
      when = next.at;
    }
    const row = again ? await commitAgain(tx, view, by, "screen", now, extra) : await commitRelease(tx, view, by, when, "screen", now, extra);
    if ("error" in row) return row;
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "post.approved", targetType: "post", targetId: id });
    await tellAnswer(tx, view, view.askedBy, { released: true }, by.id);
    return row;
  });
}

/** And, when it could not go back to what it was, why. */
export type SentBack = PostRow & { said: string | null };

export const WORDS_SENT_BACK = "It is a draft again, its time kept, and nothing went. Take those words out, then schedule it again.";

export const TIME_PASSED_WHILE_WAITING = "Its time passed while it waited: it is a draft again, its time kept, and nothing went. Schedule it again to send it.";

/**
 * To its draft, or to what it was before the ask when that is still safe. Sending back never puts anything out: a
 * scheduled post whose time passed while it waited is a draft again.
 */
export async function sendBackPost(db: Db, by: User, id: string, rawReason: unknown, input: { version?: number; asked?: string } = {}, now: Date = new Date()): Promise<Refused | SentBack> {
  const post = await postRow(db, id);
  if (!post) return { error: POST_REFUSE.notFound };
  if (!decides(by, post)) return { error: post.ownerId ? DECIDER_REFUSE.own : DECIDER_REFUSE.company };
  const reason = typeof rawReason === "string" ? rawReason.replace(/\s+/g, " ").trim() : "";
  if (!reason) return { error: RELEASE_REFUSE.reason };
  if (reason.length > POST_LIMITS.reason) return { error: RELEASE_REFUSE.reasonLong };
  if (post.state !== "waiting") return { error: RELEASE_REFUSE.notWaiting };
  if (input.version !== undefined && input.version !== post.askedVersion) return { error: RELEASE_REFUSE.askedChanged };
  if (input.asked !== undefined && input.asked !== askPrint(post)) return { error: RELEASE_REFUSE.askedChanged };
  const wanted = post.askedFrom === "scheduled" || post.askedFrom === "partly_published" || post.askedFrom === "failed" ? post.askedFrom : "draft";
  // A schedule stands only while its time is still ahead and its words may go: otherwise back is a draft, never a
  // publish.
  const late = wanted === "scheduled" && (!post.publishAt || post.publishAt.getTime() - now.getTime() <= NOW_WINDOW_MS);
  const words = wanted === "scheduled" && !late ? await postWordsStop(db, post) : null;
  const passed = late || words !== null;
  const back = passed ? "draft" : wanted;
  const said = late ? TIME_PASSED_WHILE_WAITING : words ? `${words} ${WORDS_SENT_BACK}` : null;
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(posts)
      .set({
        state: back,
        askedBy: null,
        askedAt: null,
        askedFor: null,
        askNote: null,
        askedVersion: null,
        askedFrom: null,
        sentBackBy: by.id,
        sentBackAt: now,
        sentBackReason: reason,
        inQueue: false,
        ...(passed || back === "draft" ? { frozen: null, frozenVersion: null } : {}),
        updatedAt: now,
      })
      .where(and(eq(posts.id, id), eq(posts.state, "waiting")))
      .returning();
    if (!row) return { error: RELEASE_REFUSE.notWaiting };
    // Nothing of a post that is a draft again waits to go.
    if (passed) await tx.delete(postTargets).where(and(eq(postTargets.postId, id), eq(postTargets.attempts, 0)));
    // A person's schedule stands: its publish is queued again for its own time.
    if (back === "scheduled" && row.publishAt) await enqueueJob(tx, "post.publish", { postId: id }, { runAt: row.publishAt, idempotencyKey: `${publishKey(id, row.publishAt)}:back:${now.toISOString()}` });
    await noteTheSendBack(tx, id, by, reason, now);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "post.sent_back", targetType: "post", targetId: id, ...(late ? { meta: { time_passed: true } } : words ? { meta: { words: true } } : {}) });
    await tellAnswer(tx, row, post.askedBy, { sentBack: said ? `${reason} ${said}` : reason }, by.id);
    return { ...row, said };
  });
}

/**
 * A draft's planned time: anyone who may edit it, and the version is not bumped. A scheduled post by its own right
 * (`postRight`); the old job finds nothing due.
 */
export async function movePost(db: Db, by: User, id: string, to: CalendarMove, via: Via, now: Date = new Date(), opts: { inQueue?: boolean } = {}): Promise<Refused | { item: CalendarItem; said: string | null }> {
  const view = await getPost(db, by, id);
  if (!view) return { error: POST_REFUSE.notFound };
  const networks = networksOf(view);
  if (view.state === "draft") {
    const [row] = await db.update(posts).set({ publishAt: to.at, updatedBy: by.id, updatedAt: now }).where(and(eq(posts.id, id), eq(posts.state, "draft"))).returning();
    if (!row) return { error: RELEASE_REFUSE.onlyDraftOrScheduled };
    return { item: postItem(row, networks, by, null, now), said: null };
  }
  if (view.state !== "scheduled") return { error: RELEASE_REFUSE.onlyDraftOrScheduled };
  const right = await postRight(db, by, { ownerId: view.ownerId, networks }, via);
  if (typeof right === "object") return right;
  const at = whenOf(to.at, now);
  if (!at || "error" in at) return at && "error" in at ? at : { error: POST_REFUSE.timePassed };
  const row = await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(posts).where(and(eq(posts.id, id), eq(posts.state, "scheduled"))).for("update").limit(1);
    if (!locked || locked.version !== view.version) return null;
    if (right === "ask") {
      const [asked] = await tx
        .update(posts)
        .set({ state: "waiting", askedBy: by.id, askedAt: now, askedFor: at, askNote: null, askedVersion: view.version, askedFrom: "scheduled", inQueue: opts.inQueue ?? false, ...(by.kind === "agent" ? { preparedByAgent: true } : {}), updatedAt: now })
        .where(eq(posts.id, id))
        .returning();
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "post.asked", targetType: "post", targetId: id, meta: { at: at.toISOString(), targets: view.accounts.length } });
      await tellAsked(tx, asked!, by.name || "An assistant");
      await noteTheAsk(tx, id, by, null, now);
      return asked!;
    }
    await tx.update(postTargets).set({ nextAttemptAt: at }).where(and(eq(postTargets.postId, id), eq(postTargets.state, "queued")));
    const [moved] = await tx.update(posts).set({ publishAt: at, inQueue: opts.inQueue ?? false, updatedBy: by.id, updatedAt: now }).where(eq(posts.id, id)).returning();
    await enqueueJob(tx, "post.publish", { postId: id }, { runAt: at, idempotencyKey: publishKey(id, at) });
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "post.moved", targetType: "post", targetId: id, meta: { at: at.toISOString() } });
    return moved!;
  });
  if (!row) return { error: CHANGED };
  return { item: postItem(row, networks, by, null, now), said: right === "ask" ? "It waits for a person to release it at that time." : null };
}

/** Anyone who may edit it, agents included. */
export async function unschedulePost(db: Db, by: User, id: string, now: Date = new Date()): Promise<Refused | PostRow> {
  const post = await postRow(db, id);
  if (!post) return { error: POST_REFUSE.notFound };
  if (post.state !== "scheduled") return { error: post.state === "publishing" ? RELEASE_REFUSE.publishing : RELEASE_REFUSE.onlyScheduled };
  return db.transaction(async (tx) => {
    const [locked] = await tx.select().from(posts).where(and(eq(posts.id, id), eq(posts.state, "scheduled"))).for("update").limit(1);
    if (!locked) return { error: RELEASE_REFUSE.onlyScheduled };
    await tx.delete(postTargets).where(and(eq(postTargets.postId, id), eq(postTargets.attempts, 0)));
    const [row] = await tx.update(posts).set({ state: "draft", frozen: null, frozenVersion: null, inQueue: false, updatedBy: by.id, updatedAt: now }).where(eq(posts.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "post.unscheduled", targetType: "post", targetId: id });
    return row!;
  });
}

/** Only a person, on the post's page: Growth never decides this, and neither does an assistant. */
export async function resolveTarget(db: Db, by: User, postId: string, accountId: string, outcome: unknown, rawUrl?: unknown, now: Date = new Date()): Promise<Refused | PostRow> {
  const view = await getPost(db, by, postId);
  if (!view) return { error: POST_REFUSE.notFound };
  const right = await postRight(db, by, { ownerId: view.ownerId, networks: networksOf(view) }, "screen");
  if (by.kind === "agent" || right !== "release" || !decides(by, view)) return { error: view.ownerId ? DECIDER_REFUSE.own : DECIDER_REFUSE.company };
  if (outcome !== "published" && outcome !== "not_published") return { error: "Say published (it is there) or not_published (it is not)." };
  const url = typeof rawUrl === "string" && rawUrl.trim() ? rawUrl.trim() : null;
  if (url && (!/^https:\/\/\S+$/.test(url) || url.length > POST_LIMITS.link)) return { error: "Give its address as an https address, or none." };
  const target = view.targets.find((t) => t.accountId === accountId);
  if (!target || target.state !== "unknown") return { error: RELEASE_REFUSE.notUnknown };
  return db.transaction(async (tx) => {
    const [changed] = await tx
      .update(postTargets)
      .set(
        outcome === "published"
          ? // A thread stopped part way keeps its first part's address when the person gives none.
            { state: "published", publishedAt: target.firstAttemptAt ?? now, remoteUrl: url ?? sql`${postTargets.remoteUrl}`, resolvedBy: by.id, figuresNextAt: null }
          : // Proven not there: Publish again may send it through the service chosen now.
            { state: "failed", failure: "not_there", failureDetail: "A person looked: it is not there.", resolvedBy: by.id, service: null },
      )
      .where(and(eq(postTargets.postId, postId), eq(postTargets.accountId, accountId), eq(postTargets.state, "unknown")))
      .returning();
    if (!changed) return { error: RELEASE_REFUSE.notUnknown };
    // Growth does not hold the post's id there, so its first comment is not sent; a person posts it.
    if (outcome === "published") {
      const { COMMENT_WORDS } = await import("./first-comment");
      await tx.update(firstComments).set({ state: "not_sent", failure: "no_address", failureDetail: COMMENT_WORDS.noAddress }).where(and(eq(firstComments.postId, postId), eq(firstComments.accountId, accountId), eq(firstComments.state, "after_post")));
    }
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "post.target_resolved", targetType: "post", targetId: postId, meta: { network: target.network, outcome: outcome as string } });
    const { settle } = await import("./publish");
    return settle(tx, postId, now, { told: false });
  });
}

export { networksWords };
