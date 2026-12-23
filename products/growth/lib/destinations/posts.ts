import { and, asc, eq, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import { nextEventDeliveryDelayMs } from "@codefox/shared/contracts/suite-events-delivery.ts";
import { OutboundBlockedError } from "@codefox/shared/net/outbound.ts";
import { judgeStatus } from "@codefox/shared/net/signature-profile.ts";
import { writeAudit } from "@/lib/audit/write";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { destinationPosts, destinations, type DestinationKind, type DestinationSource } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { enqueueChainOnBoot, enqueueJob, enqueueNextRun } from "@/lib/jobs/service";
import { tellManagers } from "@/lib/notifications/tell";
import { renderBody, postHeaders, type PostMessage } from "./messages";
import { openAddress, openSecret } from "./seal";
import { destinationTransport, type PostAnswer } from "./transport";
import { answerWords, failingNotice, QUEUE_FULL_WORDS } from "./words";

/**
 * Posts to destinations. An area queues a post in its own transaction; it goes on the main worker, outside any
 * transaction. Each try is the same request with the same id (a receiver drops a repeat), after 30 seconds, 2, 8 and
 * 32 minutes, then hourly, eight tries.
 * - 2xx: posted, and its body is cleared.
 * - 429, 5xx, a timeout or no answer: tried again (Retry-After honoured).
 * - A refusal that will not get better (a 4xx other than 408, 425 and 429, an address the guard refuses), or the
 * tries spent: the destination is failing. Its other posts wait 24 hours, then are dropped, and it is tried again
 * only when a person presses Try again.
 * - Slack's 400 `invalid_payload` or `no_text` is Growth's own fault: the destination stays on. A webhook's 400
 * "Queue is full" (Make's) is tried again.
 * Nothing here ever writes the address, the secret or a body into a job's payload, an activity entry or a log line.
 */

export const MAX_TRIES = 8;
/** How long a post being sent is held before another worker may take it again. */
const LEASE_MS = 2 * 60_000;
const BATCH = 10;
/** While full batches wait. */
const RUN_MS = 20_000;
/** A failing destination's posts wait this long, then are dropped. */
export const FAILING_KEEP_MS = 24 * 60 * 60_000;
export const POSTS_KEPT_DAYS = 90;
export const EVENT_POSTS_KEPT_DAYS = 30;
const DAY_MS = 24 * 60 * 60_000;
const TICK_MS = 60_000;

export interface QueuePostInput {
  destinationId: string;
  source: Exclude<DestinationSource, "test">;
  eventType: string;
  /** What it carried, for the record page ("3 alerts"): never a person's name or words. */
  summary: string;
  message: PostMessage;
  /** The person (or agent) behind it, if one is. */
  by?: string | null;
  alertIds?: readonly string[];
  /** The same reference is queued once per destination, a repeat skipped. */
  eventRef?: string;
  /** The contact it is about, if one is: its post goes when the contact is erased. */
  contactId?: string | null;
  /** Counted once for a batch in one act. */
  countedToday?: number;
}

export type QueuedPost = { postId: string } | { skipped: "off" | "gone" | "repeat" | "cap" };

/**
 * Event posts one destination takes in a UTC day unless a person set its own `event_daily_cap`: a fence against a
 * mistaken choice, such as every click of a large campaign into a small receiver. The same number is the column's
 * default.
 */
export const EVENT_DAILY_CAP = 50_000;

/**
 * Queues one post in the caller's transaction, drawn for the destination's kind now. A destination turned off takes
 * none, an event already queued by its reference is not queued again, and one past the day's limit is not queued: the
 * caller records its own skip. A failing one keeps it waiting.
 */
export async function queuePost(tx: DbOrTx, input: QueuePostInput, now: Date = new Date()): Promise<QueuedPost> {
  const [dest] = await tx
    .select({ kind: destinations.kind, state: destinations.state, cap: destinations.eventDailyCap })
    .from(destinations)
    .where(eq(destinations.id, input.destinationId))
    .limit(1);
  if (!dest) return { skipped: "gone" };
  if (dest.state === "off") return { skipped: "off" };
  if (input.source === "event" && (input.countedToday ?? (await eventsToday(tx, input.destinationId, now, dest.cap))) >= dest.cap) return { skipped: "cap" };
  const id = newId("dpo");
  const body = renderBody(dest.kind, input.message, { id, type: input.eventType, at: now });
  const inserted = await tx
    .insert(destinationPosts)
    .values({ id, destinationId: input.destinationId, source: input.source, eventType: input.eventType, summary: input.summary, body, alertIds: [...(input.alertIds ?? [])], eventRef: input.eventRef ?? null, contactId: input.contactId ?? null, state: "queued", nextAt: now, createdBy: input.by ?? null, createdAt: now })
    .onConflictDoNothing({ target: [destinationPosts.destinationId, destinationPosts.eventRef], where: sql`event_ref IS NOT NULL` })
    .returning({ id: destinationPosts.id });
  if (inserted.length === 0) return { skipped: "repeat" };
  if (dest.state === "on") await wake(tx, input.destinationId, wakeKey(input, id, now), now);
  return { postId: id };
}

/**
 * The destination's event posts since the start of `now`'s UTC day, counted no further than `upTo`. Read from the
 * posts themselves, with no counter row to lock: two acts that post to the same destinations never wait on each
 * other.
 */
export async function eventsToday(dbx: DbOrTx, destinationId: string, now: Date, upTo: number = EVENT_DAILY_CAP): Promise<number> {
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
  const [row] = await dbx.execute(
    sql`SELECT count(*)::int AS n FROM (SELECT 1 FROM destination_posts WHERE destination_id = ${destinationId} AND source = 'event' AND created_at >= ${day}::timestamptz LIMIT ${upTo}) AS today`,
  );
  return (row as { n: number }).n;
}

/**
 * A post's wake: its own, except an outgoing event's, which shares one a second with the destination's other events,
 * so a burst is one run of the sender a second.
 */
const wakeKey = (input: QueuePostInput, postId: string, now: Date): string =>
  input.source === "event" ? `destinations.send:${input.destinationId}:${now.toISOString().slice(0, 19)}` : `destinations.send:${postId}`;

/** The payload is its id alone. */
const wake = (dbx: DbOrTx, destinationId: string, key: string, runAt: Date) => enqueueJob(dbx, "destinations.send", { destinationId }, { idempotencyKey: key, runAt });

export type Verdict = "posted" | "retry" | "our_fault" | "refused";

/** `blocked` is the guard's refusal; `status` null is no answer at all. */
export function judge(kind: DestinationKind, answer: { status: number | null; text?: string; blocked?: boolean }): Verdict {
  if (answer.status === null) return answer.blocked ? "refused" : "retry";
  const verdict = judgeStatus(answer.status);
  if (verdict.ok) return "posted";
  if (kind === "slack" && answer.status === 400 && /^(invalid_payload|no_text)\b/.test(answer.text ?? "")) return "our_fault";
  if (queueFull(kind, answer.status, answer.text)) return "retry";
  return verdict.permanent ? "refused" : "retry";
}

/** Busy, not refusing, so tried again. */
const queueFull = (kind: DestinationKind, status: number | null, text: string | undefined): boolean => kind === "webhook" && status === 400 && /^Queue is full\b/.test(text ?? "");

export interface Tried {
  answer: PostAnswer | null;
  blocked: boolean;
  said: string;
}

/** Never throws. */
export async function postOnce(
  target: { kind: DestinationKind; url: string; secret: string | null },
  post: { id: string; eventType: string; body: string },
  now: Date = new Date(),
): Promise<Tried> {
  try {
    const headers = postHeaders(target.kind, post.body, { id: post.id, type: post.eventType }, target.secret, now);
    const answer = await destinationTransport().post({ url: target.url, headers, body: post.body, requireDefaultPort: target.kind === "webhook" });
    const said = queueFull(target.kind, answer.status, answer.text) ? QUEUE_FULL_WORDS : answerWords(target.kind, answer.status, slackCode(target.kind, answer.text));
    return { answer, blocked: false, said };
  } catch (err) {
    const blocked = err instanceof OutboundBlockedError;
    return { answer: null, blocked, said: blocked ? "Its address is no longer a public https address." : answerWords(target.kind, null) };
  }
}

/** One request to a kept destination: its address and secret opened only here, for this request. */
export async function tryPost(
  dest: { id: string; kind: DestinationKind; addressSealed: string; secretSealed: string | null },
  post: { id: string; eventType: string; body: string },
  now: Date = new Date(),
): Promise<Tried> {
  const url = openAddress(dest);
  if (url === null) return { answer: null, blocked: true, said: "Its address can no longer be read on this server. Remove it and add it again." };
  return postOnce({ kind: dest.kind, url, secret: openSecret(dest) }, post, now);
}

const slackCode = (kind: DestinationKind, text: string): string | null => (kind === "slack" ? (/^[a-z_]+$/.test(text) ? text : null) : null);

/**
 * Sends a destination's due posts, a few at a time, in the order they were queued. While full batches wait it claims
 * again, for up to `RUN_MS` a run. Stops at the first refusal that will not get better, leaving the rest to wait.
 */
export async function sendDuePosts(destinationId: string, db: Db = getDb(), now: () => Date = () => new Date()): Promise<{ posted: number; retried: number; failed: number }> {
  const out = { posted: 0, retried: 0, failed: 0 };
  const started = now();
  for (let claimAt = started; ; claimAt = now()) {
    if (await sendBatch(destinationId, db, now, claimAt, out)) return out;
    if (now().getTime() - started.getTime() >= RUN_MS) return out;
  }
}

/** One batch of a run: claims up to `BATCH` due posts and sends them. Answers whether the run ends here. */
async function sendBatch(destinationId: string, db: Db, now: () => Date, started: Date, out: { posted: number; retried: number; failed: number }): Promise<boolean> {
  const claimed = await db.transaction(async (tx) => {
    const [dest] = await tx.select().from(destinations).where(eq(destinations.id, destinationId)).limit(1);
    if (!dest || dest.state !== "on") return null;
    const due = await tx
      .select({ id: destinationPosts.id })
      .from(destinationPosts)
      .where(
        and(
          eq(destinationPosts.destinationId, destinationId),
          or(and(eq(destinationPosts.state, "queued"), lte(destinationPosts.nextAt, started)), and(eq(destinationPosts.state, "sending"), lt(destinationPosts.leaseUntil, started))),
        ),
      )
      .orderBy(asc(destinationPosts.createdAt), asc(destinationPosts.id))
      .limit(BATCH)
      .for("update", { skipLocked: true });
    if (due.length === 0) return { dest, posts: [] };
    const posts = await tx
      .update(destinationPosts)
      .set({ state: "sending", leaseUntil: new Date(started.getTime() + LEASE_MS) })
      .where(inArray(destinationPosts.id, due.map((d) => d.id)))
      .returning();
    return { dest, posts: posts.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id)) };
  });
  if (!claimed) return true;
  const { dest } = claimed;
  for (let i = 0; i < claimed.posts.length; i++) {
    const post = claimed.posts[i]!;
    // Read again just before the request: a person forgotten or a rule narrowed since the claim is honoured, and a post
    // whose body has gone is not sent.
    const [fresh] = await db.select({ body: destinationPosts.body, state: destinationPosts.state }).from(destinationPosts).where(eq(destinationPosts.id, post.id)).limit(1);
    if (!fresh || fresh.state !== "sending" || fresh.body === null) continue;
    const at = now();
    const tried = await tryPost(dest, { id: post.id, eventType: post.eventType, body: fresh.body }, at);
    const status = tried.answer?.status ?? null;
    const verdict = judge(dest.kind, { status, text: tried.answer?.text, blocked: tried.blocked });
    const tries = post.attempts + 1;
    const spent = verdict === "retry" && tries >= MAX_TRIES;
    await db.transaction(async (tx) => {
      if (verdict === "posted") {
        await tx.update(destinationPosts).set({ state: "posted", attempts: tries, status, reason: null, body: null, leaseUntil: null, finishedAt: at }).where(eq(destinationPosts.id, post.id));
        await tx.update(destinations).set({ lastPostedAt: at, lastError: null }).where(eq(destinations.id, dest.id));
        out.posted++;
      } else if (verdict === "retry" && !spent) {
        const wait = nextEventDeliveryDelayMs(tries, tried.answer?.retryAfterMs ?? 0) ?? 0;
        const nextAt = new Date(at.getTime() + wait);
        await tx.update(destinationPosts).set({ state: "queued", attempts: tries, status, reason: tried.said, nextAt, leaseUntil: null }).where(eq(destinationPosts.id, post.id));
        await wake(tx, dest.id, `destinations.send:${post.id}:${tries}`, nextAt);
        out.retried++;
      } else {
        const reason = spent ? `${tried.said} Tried ${MAX_TRIES} times over a day.` : tried.said;
        await tx.update(destinationPosts).set({ state: "failed", attempts: tries, status, reason: reason.slice(0, 300), body: null, leaseUntil: null, finishedAt: at }).where(eq(destinationPosts.id, post.id));
        out.failed++;
        if (verdict === "our_fault") console.error(`destinations: ${dest.id} refused post ${post.id} as malformed (${tried.answer?.text ?? "no text"})`);
        else await markFailing(tx, dest, reason, at);
      }
    });
    if (verdict === "refused" || spent) {
      // The rest wait for a person's Try again.
      const rest = claimed.posts.slice(i + 1).map((p) => p.id);
      if (rest.length) await db.update(destinationPosts).set({ state: "queued", leaseUntil: null }).where(inArray(destinationPosts.id, rest));
      return true;
    }
  }
  // A batch that was not full took everything that was due.
  return claimed.posts.length < BATCH;
}

export async function markFailing(tx: DbOrTx, dest: { id: string; name: string; kind: DestinationKind }, said: string, at: Date): Promise<void> {
  const turned = await tx
    .update(destinations)
    .set({ state: "failing", failingSince: at, lastError: said.slice(0, 300), updatedAt: at })
    .where(and(eq(destinations.id, dest.id), eq(destinations.state, "on")))
    .returning({ id: destinations.id });
  if (turned.length === 0) return;
  await writeAudit(tx, { actor: { type: "system" }, action: "destination.failing", targetType: "destination", targetId: dest.id, meta: { kind: dest.kind } });
  await tellManagers(tx, { topic: "trouble", tone: "danger", title: failingNotice(dest.name, dest.kind, said), href: `/settings/connections/${dest.id}`, groupKey: `destination:${dest.id}` });
}

export async function wakeWaiting(dbx: DbOrTx, destinationId: string, now: Date = new Date()): Promise<void> {
  const [waiting] = await dbx
    .select({ id: destinationPosts.id })
    .from(destinationPosts)
    .where(and(eq(destinationPosts.destinationId, destinationId), eq(destinationPosts.state, "queued")))
    .limit(1);
  if (waiting) await wake(dbx, destinationId, `destinations.send:${destinationId}:again:${now.toISOString()}`, now);
}

/** A failing destination's posts past a day are dropped; a post whose sender died under it is taken again. */
export async function runDestinationsTick(jobId: string, db: Db = getDb(), now: Date = new Date()): Promise<{ woken: number; dropped: number }> {
  await enqueueNextRun(db, "destinations.tick", jobId, new Date(now.getTime() + TICK_MS));
  const dropped = await db
    .update(destinationPosts)
    .set({ state: "dropped", body: null, reason: "Not sent: its destination was failing for a day.", finishedAt: now, leaseUntil: null })
    .where(
      and(
        eq(destinationPosts.state, "queued"),
        lt(destinationPosts.createdAt, new Date(now.getTime() - FAILING_KEEP_MS)),
        inArray(destinationPosts.destinationId, db.select({ id: destinations.id }).from(destinations).where(eq(destinations.state, "failing"))),
      ),
    )
    .returning({ id: destinationPosts.id });
  const due = await db
    .selectDistinct({ id: destinationPosts.destinationId })
    .from(destinationPosts)
    .innerJoin(destinations, eq(destinations.id, destinationPosts.destinationId))
    .where(
      and(
        eq(destinations.state, "on"),
        or(and(eq(destinationPosts.state, "queued"), lte(destinationPosts.nextAt, now)), and(eq(destinationPosts.state, "sending"), or(isNull(destinationPosts.leaseUntil), lt(destinationPosts.leaseUntil, now)))),
      ),
    );
  const minute = now.toISOString().slice(0, 16);
  for (const d of due) await wake(db, d.id, `destinations.send:${d.id}:tick:${minute}`, now);
  return { woken: due.length, dropped: dropped.length };
}

export async function enqueueDestinationsTickOnBoot(dbx: DbOrTx = getDb()): Promise<void> {
  await enqueueChainOnBoot(dbx, "destinations.tick", `destinations.tick:boot:${new Date().toISOString().slice(0, 16)}`);
}

export async function pruneDestinationPosts(db: Db, now: Date = new Date()): Promise<number> {
  const before = (days: number) => lt(destinationPosts.createdAt, new Date(now.getTime() - days * DAY_MS));
  const gone = await db
    .delete(destinationPosts)
    .where(
      and(
        inArray(destinationPosts.state, ["posted", "failed", "dropped"]),
        or(and(eq(destinationPosts.source, "event"), before(EVENT_POSTS_KEPT_DAYS)), before(POSTS_KEPT_DAYS)),
      ),
    )
    .returning({ id: destinationPosts.id });
  return gone.length;
}
