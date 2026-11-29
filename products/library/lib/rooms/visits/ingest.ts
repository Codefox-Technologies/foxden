/**
 * A room's tracking calls (design §11.5, §11.6): `/r/<t>/api/open`, `/beat` and `/ask`,
 * ported from the old data room's `apiOpen`, `apiBeat` and `apiAsk` (`tools/data-room/lib/app.mjs`) with
 * their rules unchanged:
 *
 * - **One visit per person.** The visit this browser names, else the person's latest one if it was heard
 *   from in the last 30 minutes (another tab, a phone waking up, a reader back from a break), else a new
 *   one. A visit the sweep already ended is reopened, so it keeps its one inbox entry.
 * - **The beat clamp** (./track.ts) runs against a watermark only beats move: an open or a question in
 *   between never shortens the next beat's allowance, and the slack one beat borrows is not lent again
 *   to the next, so two tabs of one visit cannot both claim the same seconds.
 * - **A leaving beacon** never starts a visit, and one from a page the reader has already left (it can
 *   land after the next page's open) neither ends the visit nor moves "reading now" back to it.
 * - **Fetching a page records nothing.** Only these calls do, and the browser makes its first only on a
 *   real input (components/rooms/RoomTracker.tsx).
 * - **Never an IP address**, and of the user agent only a coarse browser family.
 * - **A preview is never a visit** (0044, lib/rooms/links.ts): every call on one is refused.
 *
 * Each call is one transaction, serialised per invitee by an advisory lock, so two tabs racing never make
 * two visits. Bodies are capped at 8 KB; each link may make `LIBRARY_ROOM_CALLS_PER_MINUTE` calls a minute
 * and send `LIBRARY_ROOM_QUESTIONS_PER_HOUR` questions an hour.
 */
import { and, count, desc, eq, gt, sql } from "drizzle-orm";
import { visitSettings } from "@/lib/config/env";
import type { Db, Tx } from "@/lib/db/client";
import { invitees, roomEvents, roomQuestions, visitItems, visitPages, visits } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { roomPath } from "@/lib/outsiders/session";
import type { InviteeRow } from "@/lib/rooms/invitees";
import type { RoomRow } from "@/lib/rooms/rooms";
import { openVisit } from "@/lib/rooms/visitor";
import { questionAsked, tooShort, visitOpened, visitProgress } from "./alerts";
import { servedItem, type ServedItem } from "./parts";
import { BEAT_MS, clampBeat, HOME_KEY, isVisitId, MAX_BODY_BYTES, MAX_QUESTION, RESUME_MS, uaFamily } from "./track";
import { itemTitles } from "./words";
import { emitQuestionAsked } from "@/lib/suite-events/rooms";

type VisitRow = typeof visits.$inferSelect;

export type Call = "open" | "beat" | "ask";

export interface CallRequest {
  token: string;
  /** The room's visit cookie (verification on every visit). */
  cookie: string | undefined;
  contentType: string | null;
  /** The body as text; null when it was over MAX_BODY_BYTES. */
  body: string | null;
  userAgent: string;
}

export type CallAnswer = { status: number; json: Record<string, unknown> } | { status: 303; location: string };

/** The old room's rate limit: a fixed window per key, in this process. */
const windows = new Map<string, { start: number; n: number }>();
function limited(key: string, max: number, windowMs: number, now: number): boolean {
  const e = windows.get(key);
  if (!e || now - e.start >= windowMs) {
    if (windows.size > 10_000) windows.clear();
    windows.set(key, { start: now, n: 1 });
    return false;
  }
  e.n++;
  return e.n > max;
}

function parseBody(raw: string, type: string | null): Record<string, unknown> | null {
  if (/application\/x-www-form-urlencoded/.test(type ?? "")) return Object.fromEntries(new URLSearchParams(raw));
  try {
    const v: unknown = JSON.parse(raw || "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

interface At {
  tx: Tx;
  room: RoomRow;
  invitee: InviteeRow;
  served: ServedItem;
  body: Record<string, unknown>;
  ua: string;
  now: Date;
}

/** Calls of one invitee, one at a time: two tabs racing never make two visits. */
const lockInvitee = (tx: Tx, inviteeId: string) => tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`library.visit:${inviteeId}`}, 0))`);

async function reopen(tx: Tx, visit: VisitRow): Promise<void> {
  const short = tooShort(visitSettings().alertAfterSeconds);
  await tx
    .update(visits)
    .set({ endedAt: null, leavingAt: null, quiet: visit.quiet === short ? null : visit.quiet, progressAt: null })
    .where(eq(visits.id, visit.id));
  await tx.delete(roomEvents).where(and(eq(roomEvents.visitId, visit.id), eq(roomEvents.kind, "end")));
}

/** The visit this call belongs to, made when there is none and `create` allows it. */
async function resolveVisit(at: At, sid: unknown, { create }: { create: boolean }): Promise<{ visit: VisitRow | null; created: boolean }> {
  const { tx, room, invitee, served, ua, now } = at;
  let v: VisitRow | undefined;
  if (isVisitId(sid)) [v] = await tx.select().from(visits).where(eq(visits.id, sid));
  if (v && (v.inviteeId !== invitee.id || now.getTime() - v.lastBeatAt.getTime() >= RESUME_MS)) v = undefined;
  if (!v) [v] = await tx.select().from(visits).where(and(eq(visits.inviteeId, invitee.id), gt(visits.lastBeatAt, new Date(now.getTime() - RESUME_MS)))).orderBy(desc(visits.lastBeatAt)).limit(1);
  if (v) {
    if (v.endedAt) await reopen(tx, v);
    return { visit: v, created: false };
  }
  if (!create) return { visit: null, created: false };
  const id = newId("vis");
  const [made] = await tx
    .insert(visits)
    .values({ id, organisationId: room.organisationId, roomId: room.id, inviteeId: invitee.id, startedAt: now, lastBeatAt: now, lastCountedAt: now, firstItem: served.key, browser: uaFamily(ua) })
    .returning();
  await tx.insert(roomEvents).values({ id: newId("rev"), organisationId: room.organisationId, roomId: room.id, inviteeId: invitee.id, itemId: served.item?.id ?? null, visitId: id, kind: "visit", data: { item: served.key }, at: now });
  await tx.update(invitees).set({ firstSeenAt: sql`COALESCE(${invitees.firstSeenAt}, ${now.toISOString()}::timestamptz)` }).where(eq(invitees.id, invitee.id));
  return { visit: made!, created: true };
}

/** The item's row for this visit: made on its first open, its version and cut (and a reference's hash) kept current. */
async function touchItem(at: At, visitId: string, add: { seconds: number; depth: number }): Promise<void> {
  const { tx, room, served, now } = at;
  await tx
    .insert(visitItems)
    .values({ organisationId: room.organisationId, visitId, itemKey: served.key, itemId: served.item?.id ?? null, version: served.version, cut: served.cut, sha256: served.sha256, seconds: add.seconds, maxDepth: add.depth, firstAt: now, lastAt: now })
    .onConflictDoUpdate({
      target: [visitItems.visitId, visitItems.itemKey],
      set: {
        seconds: sql`${visitItems.seconds} + ${add.seconds}`,
        maxDepth: sql`GREATEST(${visitItems.maxDepth}, ${add.depth}::real)`,
        lastAt: now,
        version: sql`COALESCE(${served.version}::integer, ${visitItems.version})`,
        cut: sql`COALESCE(${served.cut}::text, ${visitItems.cut})`,
        sha256: sql`COALESCE(${served.sha256}::text, ${visitItems.sha256})`,
      },
    });
}

async function open(at: At): Promise<CallAnswer> {
  const { tx, room, invitee, served, body, now } = at;
  const { visit } = await resolveVisit(at, body.sid, { create: true });
  // An open is the reader arriving somewhere: whatever page said it was leaving, the visit goes on.
  await tx.update(visits).set({ lastBeatAt: now, lastItem: served.key, lastPart: null, leavingAt: null }).where(eq(visits.id, visit!.id));
  await tx.update(invitees).set({ lastSeenAt: now }).where(eq(invitees.id, invitee.id));
  await tx.insert(roomEvents).values({ id: newId("rev"), organisationId: room.organisationId, roomId: room.id, inviteeId: invitee.id, itemId: served.item?.id ?? null, visitId: visit!.id, kind: "view", data: { item: served.key, version: served.version, cut: served.cut }, at: now });
  await touchItem(at, visit!.id, { seconds: 0, depth: 0 });
  return { status: 200, json: { sid: visit!.id } };
}

async function beat(at: At): Promise<CallAnswer> {
  const { tx, room, invitee, served, body, now } = at;
  const final = body.final === true || body.final === "true";
  // A leaving beacon never starts a visit on its own.
  const { visit, created } = await resolveVisit(at, body.sid, { create: !final });
  if (!visit) return { status: 200, json: { counted: 0 } };
  const t = now.getTime();
  const mark = created ? t - BEAT_MS : (visit.lastCountedAt ?? visit.lastBeatAt).getTime();
  const counted = clampBeat(body as { active?: unknown; sections?: unknown; depth?: unknown }, { elapsedMs: t - mark, parts: served.parts.map((p) => p.id) });
  const before = visit.seconds;
  const leaving = final && (created || !visit.lastItem || visit.lastItem === served.key);
  // Nor does a beacon from the page before move "reading now" back to it.
  const whereNow = final && !leaving ? visit.lastItem : served.key;
  const top = whereNow === served.key ? Object.entries(counted.parts).sort((a, b) => b[1] - a[1])[0] : undefined;
  const [after] = await tx
    .update(visits)
    .set({
      lastBeatAt: now,
      lastCountedAt: new Date(Math.max(t, mark + counted.seconds * 1000)),
      leavingAt: leaving ? now : visit.leavingAt,
      lastItem: whereNow,
      lastPart: top ? top[0] : visit.lastItem === whereNow ? visit.lastPart : null,
      seconds: sql`${visits.seconds} + ${counted.seconds}`,
    })
    .where(eq(visits.id, visit.id))
    .returning();
  await tx.update(invitees).set({ lastSeenAt: now }).where(eq(invitees.id, invitee.id));
  await touchItem(at, visit.id, { seconds: counted.seconds, depth: counted.depth });
  for (const [part, seconds] of Object.entries(counted.parts)) {
    await tx
      .insert(visitPages)
      .values({ organisationId: room.organisationId, visitId: visit.id, itemKey: served.key, part, seconds })
      .onConflictDoUpdate({ target: [visitPages.visitId, visitPages.itemKey, visitPages.part], set: { seconds: sql`${visitPages.seconds} + ${seconds}` } });
  }
  const settings = visitSettings();
  if (before < settings.alertAfterSeconds && before + counted.seconds >= settings.alertAfterSeconds) await visitOpened(tx, { room, invitee, visit: after!, now });
  // While reading, its inbox entry shows its progress, rewritten at most every LIBRARY_ROOM_PROGRESS_MINUTES.
  else if (counted.seconds && after!.openedAt && t - (after!.progressAt ?? after!.openedAt).getTime() >= settings.progressMs) await visitProgress(tx, visit.id, now);
  return { status: 200, json: { sid: visit.id, counted: counted.seconds } };
}

async function ask(at: At, contact: string | null): Promise<CallAnswer> {
  const { tx, room, invitee, served, body, now } = at;
  const text = str(body.body).trim().slice(0, MAX_QUESTION);
  if (!text) return { status: 400, json: { error: "empty question" } };
  const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(roomQuestions).where(and(eq(roomQuestions.inviteeId, invitee.id), gt(roomQuestions.createdAt, new Date(now.getTime() - 3_600_000))));
  if (n >= visitSettings().questionsPerHour) return { status: 429, json: { error: contact ? `too many questions; write to ${contact}` : "too many questions for now" } };
  const part = served.parts.some((p) => p.id === body.section) ? str(body.section) : null;
  const { visit } = await resolveVisit(at, body.sid, { create: true });
  const id = newId("rqn");
  await tx.insert(roomQuestions).values({ id, organisationId: room.organisationId, roomId: room.id, inviteeId: invitee.id, visitId: visit!.id, itemKey: served.key, itemId: served.item?.id ?? null, part, body: text, createdAt: now });
  await tx.insert(roomEvents).values({ id: newId("rev"), organisationId: room.organisationId, roomId: room.id, inviteeId: invitee.id, itemId: served.item?.id ?? null, visitId: visit!.id, kind: "question", data: { item: served.key, part, question: id }, at: now });
  await emitQuestionAsked(tx, { room, inviteeId: invitee.id, questionId: id });
  // Last heard from moves; the beat clamp's watermark is left alone.
  await tx.update(visits).set({ lastBeatAt: now }).where(eq(visits.id, visit!.id));
  const item = (await itemTitles(tx, room.organisationId, [served.key])).get(served.key) ?? "an item";
  await questionAsked(tx, { room, invitee, visitId: visit!.id, questionId: id, text, item, part: part ? (served.parts.find((p) => p.id === part)?.title ?? part) : null, now });
  return { status: 200, json: { ok: true, sid: visit!.id } };
}

/** Where a question sent without script lands: back on its item (or the home), at the form. */
function askedPath(token: string, served: ServedItem | null, ok: boolean): string {
  const at = served?.item && !served.item.isHome ? `${roomPath(token)}/doc/${served.item.slug}` : `${roomPath(token)}/`;
  return `${at}?asked=${ok ? "1" : "0"}#ask`;
}

/** One call, answered: the route (app/(outside)/r/[token]/api/<call>/route.ts) only reads the request. */
export async function roomCall(db: Db, call: Call, req: CallRequest, now = new Date()): Promise<CallAnswer> {
  const v = await openVisit(db, req.token, req.cookie, now);
  if (!v) return { status: 404, json: { error: "not found" } };
  // A preview records nothing (0044): no visit, no question, so no alert and nothing for Fennec either.
  if (v.preview) return { status: 403, json: { error: "a preview records nothing" } };
  if (limited(`call:${v.invitee.id}`, visitSettings().callsPerMinute, 60_000, now.getTime())) return { status: 429, json: { error: "slow down" } };
  if (req.body === null) return { status: 413, json: { error: "too large" } };
  if (Buffer.byteLength(req.body) > MAX_BODY_BYTES) return { status: 413, json: { error: "too large" } };
  const body = parseBody(req.body, req.contentType);
  if (!body) return { status: 400, json: { error: "bad json" } };
  const form = call === "ask" && /form-urlencoded/.test(req.contentType ?? "");
  const key = str(body.item) || HOME_KEY;
  let served = await servedItem(db, v.room, v.reader, key);
  if (!served) {
    // A question names where it was asked; anywhere unknown is the home, as the old room took it.
    if (call !== "ask") return { status: 400, json: { error: "unknown item" } };
    served = await servedItem(db, v.room, v.reader, HOME_KEY);
  }
  const contact = v.room.contactEmail;
  const answer = await db.transaction(async (tx) => {
    await lockInvitee(tx, v.invitee.id);
    // The invitee's row as it stands now, under the lock (its alerted mark may have just been set).
    const [invitee] = await tx.select().from(invitees).where(eq(invitees.id, v.invitee.id));
    const at: At = { tx, room: v.room, invitee: invitee!, served: served!, body, ua: req.userAgent, now };
    return call === "open" ? open(at) : call === "beat" ? beat(at) : ask(at, contact);
  });
  if (form) return { status: 303, location: askedPath(req.token, served, answer.status === 200) };
  return answer;
}
