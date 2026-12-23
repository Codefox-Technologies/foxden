import { and, eq, gte, inArray, lt, or, sql } from "drizzle-orm";
import { retryDelayMs, type RetryPolicy } from "@codefox/shared/jobs/retry.ts";
import { writeAudit } from "@/lib/audit/write";
import { HEAD } from "@/lib/brand/head";
import type { Db, DbOrTx } from "@/lib/db/client";
import { posts, postTargets, socialAccounts, users } from "@/lib/db/schema";
import { enqueueJob } from "@/lib/jobs/service";
import { accountRow, markBroken, reasonOf } from "./accounts";
import { redact, SocialError } from "./errors";
import { refusalWords } from "./refusal-reasons";
import { NETWORKS } from "./networks";
import { postPublished } from "@/lib/outgoing-events/publishing";
import type { Outcome, Published, Rendition, TargetCtx } from "./networks/types";
import { tellWent } from "./notify";
import { commentsNotSent, queueCommentAfterPost } from "./first-comment";
import { mintTid } from "./networks/bluesky.server";
import { partCtx, partFailed, partOf, partsUp, partUnknown, threadOf, type ThreadStage } from "./thread";
import type { PostRow } from "./posts";
import { withSendDeadline } from "./http";
import { routeFind, routePublish } from "./routes";
import type { FakeScript } from "./routes/fake";
import { serviceOfAccount } from "./services";
import type { BrokenReason } from "./words";

/**
 * Exactly once per target. A post's due targets are claimed in one transaction that commits before any network call;
 * each is sent outside one, and its outcome recorded by its kind, never by a status number. Every target has its own
 * retry key, minted at release. One whose last outcome was not proven is never simply sent again: the route is asked
 * first (`find`). Found is published; proven absent is sent again under the same key; "cannot tell", or a retry under
 * another route, is "not known", for a person to say. A thread does the same part by part.
 */

/**
 * The send ends by `deadlineMs`, shorter than a claim, with every request in it bound to that deadline, so no request
 * of a live worker is still in flight when its claim runs out. Every write of an outcome is fenced on the attempt
 * that claimed it.
 */
const TIMING = { leaseMs: 5 * 60_000, deadlineMs: 4 * 60_000, beatMs: 30_000 };
let timing = { ...TIMING };
const timingNow = () => timing;
/**
 * Up to 30 minutes for a video's upload, under a claim of three minutes that the beat renews while its worker lives:
 * a worker that dies mid-upload lets its line go within three minutes.
 */
const videoTiming = () => (timing.deadlineMs === TIMING.deadlineMs ? { leaseMs: 3 * 60_000, deadlineMs: 30 * 60_000 } : undefined);
export const LEASE_MS = TIMING.leaseMs;
/** Null puts the real ones back. */
export function setPublishTimingForTests(t: Partial<typeof TIMING> | null): void {
  timing = { ...TIMING, ...(t ?? {}) };
}
export const MAX_ATTEMPTS = 5;
const RETRY: RetryPolicy = { baseMs: 60_000, factor: 2, capMs: 30 * 60_000, jitter: 0.1, honourRetryAfter: true };
const DAY_MS = 86_400_000;
/** A service may say "still publishing" this long before the line is not known. */
export const PENDING_FOR_MS = DAY_MS;

type TargetRow = typeof postTargets.$inferSelect;

export const FAILURE_WORDS: Record<string, (network: string) => string> = {
  auth: (n) => `${n} refused the connection: reconnect the account, then publish again to it.`,
  forbidden: (n) => `${n} does not let this connection post: reconnect it and allow posting, then publish again.`,
  not_found: (n) => `${n} says the account is gone, or no longer yours to post to.`,
  refused: (n) => `${n} refused the post.`,
  transient: (n) => `${n} did not answer, five tries over about a quarter of an hour. Nothing reached it.`,
  rate_limited: (n) => `${n} kept saying "not now", five tries over about a quarter of an hour. Nothing reached it.`,
  service_pending: (n) => `The posting service held it for a day and never said whether it went to ${n}. Look at the account: if it is there, say so; if not, publish it again.`,
  network_pending: (n) => `${n} was still preparing the file a day later, so nothing was posted. Publish it again, or post it by hand.`,
  service_changed: (n) => `It was to go to ${n} through the company's earlier posting service, so it did not go.`,
  broken: (n) => `The ${n} account needs reconnecting: reconnect it, then publish again to it.`,
  disconnected: () => "The account was disconnected before it went.",
  owner_left: () => "Its owner no longer has access, so it was left out.",
  other_route: (n) => `It was sent to ${n} another way before, and from here there is no telling whether that arrived.`,
  cannot_tell: (n) => `${HEAD.name} sent it, heard nothing back, and cannot ask ${n} whether it arrived. Look at the account: if it is there, say so; if not, publish it again.`,
  not_there: () => "A person looked: it is not there.",
  service_thread: (n) => `The posting service says the thread did not go to ${n}, and does not say which parts are up. Look at the account: if it is all there, say so; if not, delete the parts that are up and publish again.`,
};

/**
 * A line that uploads a video is a job of its own on the worker's video lane, so a long upload never holds the main
 * worker, and the post's other lines are never claimed under it.
 */
// A PDF's upload is a video's in all but kind: the same longer line.
const sendsVideo = (post: PostRow, t: Pick<TargetRow, "accountId" | "route">): boolean => {
  const r = (post.frozen as Record<string, Rendition> | null)?.[t.accountId];
  return t.route !== "manual" && !!(r?.video || r?.document);
};

/** Keyed by the due instance it is for, so the minute's sweep queues it once. */
async function queueVideoLine(db: DbOrTx, postId: string, t: Pick<TargetRow, "accountId" | "state" | "attempts" | "nextAttemptAt" | "leaseUntil">): Promise<void> {
  const at = t.state === "queued" ? t.nextAttemptAt : t.leaseUntil;
  const due = `${t.state === "queued" ? "q" : "l"}:${t.attempts}:${at?.toISOString() ?? "now"}`;
  await enqueueJob(db, "post.publish_video", { postId, accountId: t.accountId }, { ...(at ? { runAt: at } : {}), idempotencyKey: `post.publish_video:${postId}:${t.accountId}:${due}` });
}

/**
 * The post's own run claims every due line but those that upload a video, which it answers as `videos`; a video
 * line's job claims only its line (`only`).
 */
async function claim(db: Db, postId: string, now: Date, only?: string): Promise<{ post: PostRow; targets: Array<TargetRow & { inDoubtNow: boolean }>; videos: TargetRow[] } | null> {
  return db.transaction(async (tx) => {
    const [post] = await tx.select().from(posts).where(eq(posts.id, postId)).for("update").limit(1);
    if (!post) return null;
    // A post that waits for a person, or was taken off the schedule, has nothing to send.
    if (post.state !== "scheduled" && post.state !== "publishing") return null;
    if (post.state === "scheduled" && post.publishAt && post.publishAt.getTime() > now.getTime()) return null;
    const lines = await tx
      .select()
      .from(postTargets)
      .where(
        and(
          eq(postTargets.postId, postId),
          only ? eq(postTargets.accountId, only) : undefined,
          or(and(eq(postTargets.state, "queued"), sql`${postTargets.nextAttemptAt} <= ${now.toISOString()}::timestamptz`), and(eq(postTargets.state, "publishing"), sql`${postTargets.leaseUntil} < ${now.toISOString()}::timestamptz`)),
        ),
      )
      .orderBy(postTargets.position)
      .for("update", { skipLocked: true });
    const videos = only ? [] : lines.filter((t) => sendsVideo(post, t));
    const due = only ? lines : lines.filter((t) => !sendsVideo(post, t));
    if (post.state === "scheduled") await tx.update(posts).set({ state: "publishing", updatedAt: now }).where(eq(posts.id, postId));
    if (!due.length) return { post: { ...post, state: "publishing" }, targets: [], videos };
    const accounts = new Map((await tx.select({ id: socialAccounts.id, route: socialAccounts.route }).from(socialAccounts).where(inArray(socialAccounts.id, due.map((t) => t.accountId)))).map((a) => [a.id, a]));
    const claimed = [];
    for (const t of due) {
      // A row whose lease ran out was sent by a worker that died before it wrote the answer down: in doubt.
      const inDoubtNow = t.state === "publishing" || t.inDoubt;
      const account = accounts.get(t.accountId);
      const route = t.route ?? account?.route ?? "direct";
      const [row] = await tx
        .update(postTargets)
        .set({ state: "publishing", attempts: sql`${postTargets.attempts} + 1`, leaseUntil: new Date(now.getTime() + timing.leaseMs), firstAttemptAt: t.firstAttemptAt ?? now, route, inDoubt: inDoubtNow })
        .where(and(eq(postTargets.postId, postId), eq(postTargets.accountId, t.accountId)))
        .returning();
      claimed.push({ ...row!, inDoubtNow });
    }
    return { post: { ...post, state: "publishing" }, targets: claimed, videos };
  });
}

/**
 * "Did not go" means proven not taken. A target that may have landed once (`in_doubt`, sticky: a throttle, a wait or
 * a reschedule never clears it) is asked about before any resend, and when it runs out of tries it is not known,
 * never "did not go", so Publish again is never offered for it.
 */
async function record(db: Db, t: TargetRow, outcome: Outcome | { kind: "skipped"; code: string } | { kind: "unknown"; code: string } | { kind: "wait"; until: Date; why: string }, now: Date): Promise<Date | null> {
  // A worker held up past its claim finds the row taken by the next attempt and writes nothing.
  const key = and(eq(postTargets.postId, t.postId), eq(postTargets.accountId, t.accountId), eq(postTargets.state, "publishing"), eq(postTargets.attempts, t.attempts));
  const network = NETWORKS[t.network].label;
  const thread = t.stage.thread ? threadOf(t.stage) : null;
  const up = thread?.sent.length ?? 0;
  const rootUrl = thread?.sent[0] ? { remoteUrl: thread.sent[0].url } : {};
  const failed = (why: string) => (thread ? partFailed(up, thread.total, why) : why);
  const notKnown = (why: string) => (thread ? partUnknown(up, thread.total, why) : why);
  if (outcome.kind === "published") {
    // In the same transaction: its first comment is due now.
    await db.transaction(async (tx) => {
      const [done] = await tx.update(postTargets).set({ state: "published", remoteId: outcome.remoteId, remoteUrl: outcome.url, publishedAt: outcome.at, leaseUntil: null, inDoubt: false, failure: null, failureDetail: null, figuresNextAt: new Date(outcome.at.getTime() + 3_600_000) }).where(key).returning({ a: postTargets.accountId });
      if (done) await queueCommentAfterPost(tx, t.postId, t.accountId, now);
    });
    return null;
  }
  if (outcome.kind === "wait") {
    await db.update(postTargets).set({ state: "queued", nextAttemptAt: outcome.until, leaseUntil: null, attempts: sql`greatest(${postTargets.attempts} - 1, 0)`, failure: "waiting", failureDetail: outcome.why }).where(key);
    return outcome.until;
  }
  if (outcome.kind === "pending") {
    // The service holds it: asked again, not a try. A day of "still publishing" is not known. A direct network still
    // preparing a video has been sent no post yet, only the file: its doubt stays as it was, and a day of preparing is a
    // line that did not go.
    const direct = t.route === "direct";
    if (t.firstAttemptAt && now.getTime() - t.firstAttemptAt.getTime() >= PENDING_FOR_MS) {
      if (direct && !t.inDoubt) await db.update(postTargets).set({ state: "failed", leaseUntil: null, failure: "network_pending", failureDetail: failed(FAILURE_WORDS.network_pending!(network)) }).where(key);
      else await db.update(postTargets).set({ state: "unknown", leaseUntil: null, inDoubt: true, failure: direct ? "cannot_tell" : "service_pending", failureDetail: notKnown(FAILURE_WORDS[direct ? "cannot_tell" : "service_pending"]!(network)) }).where(key);
      return null;
    }
    await db.update(postTargets).set({ state: "queued", nextAttemptAt: outcome.retryAfter, leaseUntil: null, inDoubt: direct ? t.inDoubt : true, attempts: sql`greatest(${postTargets.attempts} - 1, 0)`, failure: null, failureDetail: redact(outcome.detail) }).where(key);
    return outcome.retryAfter;
  }
  if (outcome.kind === "skipped" || outcome.kind === "unknown") {
    const why = FAILURE_WORDS[outcome.code]?.(network) ?? "";
    // A thread with parts up is never "left out": it stopped part way, and publishing again sends the rest.
    const state = outcome.kind === "skipped" && up ? "failed" : outcome.kind;
    await db.update(postTargets).set({ state, leaseUntil: null, failure: outcome.code, failureDetail: (state === "unknown" ? notKnown(why) : failed(why)) || null, ...rootUrl }).where(key);
    return null;
  }
  if (outcome.kind === "in_doubt") {
    // Sent, the answer lost: the next claim asks the network before anything is sent again.
    await db.update(postTargets).set({ inDoubt: true, failureDetail: thread ? `Part ${up + 1} of ${thread.total}: ${redact(outcome.detail)}` : redact(outcome.detail) }).where(key);
    return t.leaseUntil ?? new Date(now.getTime() + timing.leaseMs);
  }
  if (outcome.kind === "rate_limited" || outcome.kind === "transient") {
    // A thread counts its tries part by part.
    const next = thread?.next;
    if (next) next.tries = (next.tries ?? 0) + 1;
    const tries = next?.tries ?? t.attempts;
    const stage = thread ? { stage: { ...t.stage, thread } } : {};
    if (tries >= MAX_ATTEMPTS) {
      // Proven not taken only if no earlier send may have landed. "Nothing reached it" is only true of a line with nothing
      // up.
      const known = refusalWords(t.network, outcome.detail, outcome.errorCode);
      const why = up
        ? `${known ?? `${network} did not take it.`} Five tries over about a quarter of an hour.`
        : known ? `${known} Nothing reached it after five tries.` : FAILURE_WORDS[outcome.kind]!(network);
      if (t.inDoubt) await db.update(postTargets).set({ state: "unknown", leaseUntil: null, failure: "cannot_tell", failureDetail: notKnown(FAILURE_WORDS.cannot_tell!(network)), ...rootUrl, ...stage }).where(key);
      else await db.update(postTargets).set({ state: "failed", leaseUntil: null, failure: outcome.kind, failureDetail: failed(why), ...rootUrl, ...stage }).where(key);
      return null;
    }
    const after = new Date(Math.max(outcome.retryAfter?.getTime() ?? 0, now.getTime() + retryDelayMs(RETRY, tries)));
    await db.update(postTargets).set({ state: "queued", nextAttemptAt: after, leaseUntil: null, failure: null, failureDetail: thread ? `Part ${up + 1} of ${thread.total}: ${redact(outcome.detail)}` : redact(outcome.detail), ...stage }).where(key);
    return after;
  }
  // The network refused before it took it: never retried by Growth. A refusal of a resend says nothing of an earlier
  // send that may have landed: not known. There in some form, not as a post (a TikTok inbox draft): not known, never
  // offered again.
  if ("notKnown" in outcome && outcome.notKnown) {
    await db.update(postTargets).set({ state: "unknown", leaseUntil: null, inDoubt: true, failure: "not_posted", failureDetail: notKnown(redact(outcome.detail)), ...rootUrl }).where(key);
    return null;
  }
  const named = "reason" in outcome && outcome.reason ? (outcome.reason as BrokenReason) : null;
  const code = named === "service_changed" ? named : outcome.kind;
  if (t.inDoubt && outcome.kind !== "refused") await db.update(postTargets).set({ state: "unknown", leaseUntil: null, failure: "cannot_tell", failureDetail: notKnown(FAILURE_WORDS.cannot_tell!(network)), ...rootUrl }).where(key);
  else await db.update(postTargets).set({ state: "failed", leaseUntil: null, inDoubt: false, failure: code, failureDetail: failed(`${(code === outcome.kind ? refusalWords(t.network, outcome.detail, outcome.errorCode) : null) ?? FAILURE_WORDS[code]!(network)} ${redact(outcome.detail)}`.trim()), ...rootUrl }).where(key);
  if (outcome.kind !== "refused") {
    const account = await accountRow(db, t.accountId);
    const reason = "unreadable" in outcome && outcome.unreadable ? "unreadable" : (named ?? reasonOf(new SocialError(outcome.kind, outcome.detail)));
    if (account && reason) await markBroken(db, account, reason, outcome.detail, now);
  }
  return null;
}

/** Against its network's allowance (or a practice account's own). */
async function allowanceWait(db: Db, account: NonNullable<Awaited<ReturnType<typeof accountRow>>>, now: Date): Promise<{ until: Date; why: string } | null> {
  const fake = (account.config as { fake?: FakeScript }).fake;
  const network = NETWORKS[account.network];
  const max = account.route === "fake" && fake?.perDay !== undefined ? fake.perDay : network.limits.postsPerDay?.max;
  if (max === undefined) return null;
  const since = new Date(now.getTime() - DAY_MS);
  const went = await db
    .select({ at: postTargets.publishedAt })
    .from(postTargets)
    .where(and(eq(postTargets.accountId, account.id), eq(postTargets.state, "published"), gte(postTargets.publishedAt, since)))
    .orderBy(postTargets.publishedAt);
  if (went.length < max) return null;
  const until = new Date(went[went.length - max]!.at!.getTime() + DAY_MS);
  const hhmm = `${String(until.getUTCHours()).padStart(2, "0")}:${String(until.getUTCMinutes()).padStart(2, "0")} UTC`;
  return { until, why: `Waiting for its turn: ${network.label} takes ${max} posts a day from one account; this goes at ${hhmm}.` };
}

async function ownerStays(db: Db, ownerId: string): Promise<boolean> {
  const [u] = await db.select({ id: users.id }).from(users).where(eq(users.id, ownerId)).limit(1);
  if (!u) return false;
  const { decideAccess } = await import("@/lib/access/feed");
  try {
    return (await decideAccess(ownerId)).allow;
  } catch {
    // Admin's feed did not answer: a person is not cut off on a blip.
    return true;
  }
}

/** Sent (or asked about) once. */
async function sendOne(db: Db, post: PostRow, t: TargetRow & { inDoubtNow: boolean }, now: Date): Promise<Date | null> {
  const account = await accountRow(db, t.accountId);
  // A line that may already have gone is never "left out": with its account gone, there is no asking, so not known.
  const gone = !account || account.state === "disconnected" ? "disconnected" : post.ownerId && !(await ownerStays(db, post.ownerId)) ? "owner_left" : null;
  if (gone || !account) return record(db, t, t.inDoubtNow ? { kind: "unknown", code: "cannot_tell" } : { kind: "skipped", code: gone ?? "disconnected" }, now);
  // By hand: nothing is sent; its person is told now.
  if (t.route === "manual" || account.route === "manual") {
    const { dueByHand } = await import("./by-hand");
    const label = account.network === "other" && typeof account.config.networkName === "string" ? account.config.networkName : NETWORKS[account.network].label;
    await dueByHand(db, post, t, { handle: account.handle, networkLabel: label }, now);
    return null;
  }
  // A retry under another route than the first attempt's cannot ask the first route: not known.
  if (t.attempts > 1 && t.route && t.route !== account.route) return record(db, t, { kind: "unknown", code: "other_route" }, now);
  // The same under another posting service: the first may have it, or post it a minute later.
  if (t.service && account.route === "service" && serviceOfAccount(account) !== t.service) return record(db, t, { kind: "unknown", code: "other_route" }, now);
  const rendition = (post.frozen as Record<string, Rendition> | null)?.[t.accountId];
  if (!rendition) return record(db, t, { kind: "refused", detail: "Nothing was frozen for this account at release." }, now);
  const ctx: TargetCtx = {
    postId: post.id,
    accountId: t.accountId,
    key: t.key,
    stage: t.stage,
    firstAttemptAt: t.firstAttemptAt ?? now,
    saveStage: async (stage) => {
      await db.update(postTargets).set({ stage }).where(and(eq(postTargets.postId, t.postId), eq(postTargets.accountId, t.accountId), eq(postTargets.attempts, t.attempts)));
      ctx.stage = stage;
    },
  };
  // A thread sent part by part asks about the part in flight, never the line: its key is part 1's.
  const partwise = !!rendition.parts?.length && account.route !== "service";
  if (t.inDoubtNow && !partwise) {
    const asked = await underClaim(db, t, () => routeFind(db, account, ctx, rendition));
    if (asked === null) return null;
    // Still in doubt, asked again next time.
    const found = typeof asked === "object" && "kind" in asked ? "cannot_ask" : asked;
    if (found === "cannot_ask") return record(db, t, { kind: "in_doubt", detail: "The network did not say in time whether it has it." }, now);
    if (found === "cannot_tell") return record(db, t, { kind: "unknown", code: "cannot_tell" }, now);
    if (typeof found === "object") return record(db, t, { kind: "published", ...(found.found as Published) }, now);
    // Proven not there. Sent again below, under the same key.
  } else if (account.state === "broken" && !(partwise && t.inDoubtNow && threadOf(t.stage).next)) {
    // Nothing is sent to an account that needs reconnecting; once it is, Publish again sends this one. A thread's part in
    // flight is asked about first, in `sendThread`.
    await db
      .update(postTargets)
      .set({ state: "failed", leaseUntil: null, failure: "broken", failureDetail: t.stage.thread ? partFailed(partsUp(t.stage), threadOf(t.stage).total, FAILURE_WORDS.broken!(NETWORKS[t.network].label)) : FAILURE_WORDS.broken!(NETWORKS[t.network].label) })
      .where(and(eq(postTargets.postId, t.postId), eq(postTargets.accountId, t.accountId), eq(postTargets.state, "publishing"), eq(postTargets.attempts, t.attempts)));
    return null;
  }
  const wait = await allowanceWait(db, account, now);
  if (wait) return record(db, t, { kind: "wait", ...wait }, now);
  // Kept just before it goes, never at the claim, where a line that is never sent would keep a service it never went
  // through.
  if (account.route === "service" && !t.service) {
    await db.update(postTargets).set({ service: serviceOfAccount(account) }).where(and(eq(postTargets.postId, t.postId), eq(postTargets.accountId, t.accountId), eq(postTargets.attempts, t.attempts)));
  }
  if (partwise) return sendThread(db, account, rendition, t, ctx, now);
  // A longer deadline, and a claim as much longer.
  const outcome = await underClaim(db, t, () => routePublish(db, account, rendition, ctx), rendition.video || rendition.document ? videoTiming() : undefined);
  if (outcome === null) return null;
  // A thread the service took and could not send: some parts may be up, and it does not say which.
  if (rendition.parts && ctx.stage.servicePostId && ["auth", "forbidden", "not_found", "refused"].includes(outcome.kind)) return record(db, t, { kind: "unknown", code: "service_thread" }, now);
  return record(db, t, outcome, now);
}

/**
 * A part is written down (with its key) before it is sent and recorded up the moment it is; one in doubt is asked
 * about before any resend.
 */
async function sendThread(db: Db, account: NonNullable<Awaited<ReturnType<typeof accountRow>>>, rendition: Rendition, line: TargetRow & { inDoubtNow: boolean }, base: TargetCtx, now: Date): Promise<Date | null> {
  const total = rendition.parts!.length + 1;
  const thread: ThreadStage = { ...threadOf(base.stage), total };
  let t = line;
  let asking = t.inDoubtNow;
  const save = async () => {
    await base.saveStage({ ...base.stage, thread });
    t = { ...t, stage: base.stage };
  };
  await save();
  while (thread.sent.length < total) {
    const i = thread.sent.length;
    const part = partOf(rendition, i);
    // Only a part that was written down before can have gone already: with none in flight there is nothing to ask about.
    const sentBefore = !!thread.next;
    if (!sentBefore && t.inDoubt) {
      t = { ...t, inDoubt: false };
      await db.update(postTargets).set({ inDoubt: false }).where(and(eq(postTargets.postId, t.postId), eq(postTargets.accountId, t.accountId), eq(postTargets.attempts, t.attempts)));
    }
    // Part 1 goes under the line's own key; each later part under its own.
    thread.next ??= { key: i === 0 ? t.key : account.network === "bluesky" ? mintTid() : `${t.key}:p${i + 1}`, at: now.toISOString(), stage: {} };
    if (!sentBefore) await save();
    const ctx = partCtx(base, thread, save);
    let outcome: Outcome | null = null;
    if (asking && sentBefore) {
      const asked = await underClaim(db, t, () => routeFind(db, account, ctx, part));
      if (asked === null) return null;
      const found = typeof asked === "object" && "kind" in asked ? "cannot_ask" : asked;
      if (found === "cannot_ask") return record(db, t, { kind: "in_doubt", detail: "The network did not say in time whether it has it." }, now);
      if (found === "cannot_tell") return record(db, t, { kind: "unknown", code: "cannot_tell" }, now);
      if (typeof found === "object") outcome = { kind: "published", ...found.found };
    }
    asking = false;
    outcome ??= await underClaim(db, t, () => routePublish(db, account, part, ctx), part.video ? videoTiming() : undefined);
    if (outcome === null) return null;
    if (outcome.kind !== "published") {
      t = { ...t, stage: base.stage };
      return record(db, t, outcome, now);
    }
    const cid = thread.next.stage.cid;
    thread.sent.push({ id: outcome.remoteId, ...(typeof cid === "string" ? { cid } : {}), url: outcome.url, at: outcome.at.toISOString() });
    delete thread.next;
    // This part is proven up: a later part's refusal is that part's alone.
    t = { ...t, inDoubt: false };
    await save();
    await db.update(postTargets).set({ inDoubt: false }).where(and(eq(postTargets.postId, t.postId), eq(postTargets.accountId, t.accountId), eq(postTargets.attempts, t.attempts)));
  }
  const root = thread.sent[0]!;
  return record(db, t, { kind: "published", remoteId: root.id, url: root.url, at: new Date(root.at) }, now);
}

/**
 * The claim is checked and renewed first, renewed every beat while the call runs, and the call cut at the send's
 * deadline. Null when the claim was no longer this attempt's: nothing is sent.
 */
async function underClaim<T extends Outcome | Awaited<ReturnType<typeof routeFind>>>(db: Db, t: TargetRow, call: () => Promise<T>, longer?: { leaseMs: number; deadlineMs: number }): Promise<T | Outcome | null> {
  const timing = longer ? { ...timingNow(), ...longer } : timingNow();
  const mine = and(eq(postTargets.postId, t.postId), eq(postTargets.accountId, t.accountId), eq(postTargets.state, "publishing"), eq(postTargets.attempts, t.attempts));
  const renew = async () => (await db.update(postTargets).set({ leaseUntil: sql`now() + ${`${timing.leaseMs} milliseconds`}::interval` }).where(mine).returning({ a: postTargets.attempts })).length > 0;
  if (!(await renew())) {
    console.warn(`[social] ${t.postId}/${t.accountId}: attempt ${t.attempts} is no longer this worker's; nothing sent.`);
    return null;
  }
  const at = Date.now() + timing.deadlineMs;
  let timer: NodeJS.Timeout | undefined;
  let lost: (o: Outcome) => void = () => {};
  // What it would record is fenced on this attempt anyway.
  const beat =
    timing.beatMs > 0
      ? setInterval(() => void renew().then((mineStill) => (mineStill ? undefined : lost({ kind: "in_doubt", detail: "Another attempt has this line now." }))).catch(() => {}), timing.beatMs)
      : null;
  try {
    const cut = new Promise<Outcome>((done) => {
      lost = done;
      timer = setTimeout(() => done({ kind: "in_doubt", detail: "No answer within the send's time limit." }), timing.deadlineMs);
    });
    return await Promise.race([withSendDeadline(at, call), cut]);
  } finally {
    if (beat) clearInterval(beat);
    clearTimeout(timer);
  }
}

/** `published` (all), `partly_published` (some) or `failed` (none), once no target is waiting or going. */
export async function settle(dbx: DbOrTx, postId: string, now: Date, opts: { told?: boolean } = {}): Promise<PostRow> {
  const [post] = await dbx.select().from(posts).where(eq(posts.id, postId)).limit(1);
  const all = await dbx.select({ state: postTargets.state, route: postTargets.route, stage: postTargets.stage }).from(postTargets).where(eq(postTargets.postId, postId));
  if (!post || all.some((r) => r.state === "queued" || r.state === "publishing") || !all.length) return post!;
  // A line due by hand never holds the others: the post settles on them, and again when the line is marked.
  if (all.some((r) => r.state === "by_hand") && all.every((r) => r.route === "manual")) return post;
  const rows = all.filter((r) => r.state !== "by_hand");
  if (post.state !== "publishing" && post.state !== "partly_published" && post.state !== "failed") return post;
  const counts = { published: 0, failed: 0, unknown: 0, skipped: 0 };
  for (const r of rows) counts[r.state as keyof typeof counts] += 1;
  const state = counts.published === rows.length ? "published" : counts.published > 0 ? "partly_published" : counts.unknown > 0 || rows.some((r) => partsUp(r.stage) > 0) ? "partly_published" : "failed";
  const [row] = await dbx.update(posts).set({ state, finishedAt: post.finishedAt ?? now, updatedAt: now }).where(eq(posts.id, postId)).returning();
  await commentsNotSent(dbx, postId);
  if (post.state === "publishing") {
    await writeAudit(dbx, { actor: { type: "system" }, action: "post.published", targetType: "post", targetId: postId, meta: counts });
    if (opts.told !== false) await tellWent(dbx, row!, counts);
    // Once a post. Never its words.
    if (counts.published > 0) {
      const went = await dbx
        .select({ network: socialAccounts.network, config: socialAccounts.config, url: postTargets.remoteUrl })
        .from(postTargets)
        .innerJoin(socialAccounts, eq(socialAccounts.id, postTargets.accountId))
        .where(and(eq(postTargets.postId, postId), eq(postTargets.state, "published")))
        .orderBy(postTargets.position);
      const label = (a: (typeof went)[number]) => (a.network === "other" && typeof a.config.networkName === "string" ? a.config.networkName : NETWORKS[a.network].label);
      await postPublished(dbx, postId, went.map((a) => ({ network: a.network, name: label(a), url: a.url })), now);
    }
  }
  return row!;
}

export async function runPostPublish(db: Db, postId: string, now: Date = new Date()): Promise<void> {
  const claimed = await claim(db, postId, now);
  if (!claimed) return;
  // On the worker's video lane.
  for (const t of claimed.videos) await queueVideoLine(db, postId, t);
  let next: Date | null = null;
  for (const t of claimed.targets) {
    const again = await sendOne(db, claimed.post, t, now);
    if (again && (!next || again < next)) next = again;
  }
  await db.transaction((tx) => settle(tx, postId, new Date()));
  if (next) await enqueueJob(db, "post.publish", { postId }, { runAt: next, idempotencyKey: `post.publish:${postId}:${next.toISOString()}` });
}

/** Claimed alone, sent (or asked about) once under its own longer claim. */
export async function runVideoLine(db: Db, postId: string, accountId: string, now: Date = new Date()): Promise<void> {
  const claimed = await claim(db, postId, now, accountId);
  const t = claimed?.targets[0];
  if (!claimed || !t) return;
  await sendOne(db, claimed.post, t, now);
  await db.transaction((tx) => settle(tx, postId, new Date()));
  const [after] = await db.select().from(postTargets).where(and(eq(postTargets.postId, postId), eq(postTargets.accountId, accountId), eq(postTargets.state, "queued"))).limit(1);
  if (after) await queueVideoLine(db, postId, after);
}

export async function duePosts(db: Db, now: Date, limit = 100): Promise<string[]> {
  const rows = await db
    .selectDistinct({ id: postTargets.postId })
    .from(postTargets)
    .innerJoin(posts, eq(posts.id, postTargets.postId))
    .where(
      and(
        or(and(eq(posts.state, "scheduled"), lt(posts.publishAt, new Date(now.getTime() + 1))), eq(posts.state, "publishing")),
        or(and(eq(postTargets.state, "queued"), sql`${postTargets.nextAttemptAt} <= ${now.toISOString()}::timestamptz`), and(eq(postTargets.state, "publishing"), sql`${postTargets.leaseUntil} < ${now.toISOString()}::timestamptz`)),
      ),
    )
    .limit(limit);
  return rows.map((r) => r.id);
}
