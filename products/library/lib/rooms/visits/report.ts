/**
 * MCP's `room_activity` (design §12, §11.5): what happened in the rooms
 * the caller may see, newest first, as the room's Activity screen has it: visits (with their time per item and
 * per page or section), questions and downloads. A room is seen as on screen (`roomFor`): by its owner, and by
 * anyone who may edit pages in its space, an agent by its own right there (never its owner's). Any other room,
 * a reader's or another organisation's, answers nothing. It reads; nothing reaches a visitor through it.
 */
import { and, desc, eq, gte, inArray, isNull } from "drizzle-orm";
import { env, visitSettings } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { invitees, roomEvents, roomItems, roomQuestions, rooms, visitItems, visitPages, visits } from "@/lib/db/schema";
import { sourceSpaceIds, type RoomRow } from "@/lib/rooms/rooms";
import { canEditPages, listSpaces } from "@/lib/spaces/access";
import { shownVersions } from "./activity";
import { openCutParts } from "./parts";
import { latestReplies } from "./questions";
import { HOME_KEY } from "./track";
import { itemTitles } from "./words";

export const ACTIVITY_KINDS = ["visit", "question", "download"] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];
export const ACTIVITY_MAX = 200;
export const ACTIVITY_MAX_OFFSET = 10_000;

export interface ActivityAsk {
  room?: string;
  since?: Date;
  kind?: ActivityKind;
  limit: number;
  offset: number;
}

export interface Caller {
  id: string;
  organisationId: string;
  role: "admin" | "member";
  kind: "person" | "agent";
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/**
 * The rooms this caller may see (`roomFor`'s rule, over one read of their spaces), or the one named among them.
 * Seeing a room needs edit, which an agent's manage right includes whether or not a person manages beside it, so
 * the agent rule for manage (writes', `lib/write/access.ts`) changes nothing here.
 */
async function visibleRooms(db: DbOrTx, caller: Caller, roomId?: string): Promise<RoomRow[]> {
  // A deleted room (0044) answers as one that does not exist.
  const live = await db.select().from(rooms).where(and(eq(rooms.organisationId, caller.organisationId), isNull(rooms.deletedAt), ...(roomId ? [eq(rooms.id, roomId)] : []))).orderBy(desc(rooms.createdAt));
  if (!live.length) return [];
  const spaces = new Map((await listSpaces(db, { id: caller.id, organisationId: caller.organisationId, role: caller.role })).map((s) => [s.id, s]));
  return live.filter((r) => {
    const space = spaces.get(r.spaceId);
    return !!space && (r.ownerId === caller.id || canEditPages(space));
  });
}

export async function roomActivityReport(db: DbOrTx, caller: Caller, ask: ActivityAsk, now = new Date()) {
  const seen = await visibleRooms(db, caller, ask.room);
  if (!seen.length) return { rooms: [], activity: [], next_offset: null };
  const ids = seen.map((r) => r.id);
  const byId = new Map(seen.map((r) => [r.id, r]));
  const want = (k: ActivityKind) => !ask.kind || ask.kind === k;
  const take = ask.offset + ask.limit + 1;
  const since = ask.since;

  const vs = want("visit") ? await db.select().from(visits).where(and(inArray(visits.roomId, ids), ...(since ? [gte(visits.lastBeatAt, since)] : []))).orderBy(desc(visits.startedAt)).limit(take) : [];
  const qs = want("question") ? await db.select().from(roomQuestions).where(and(inArray(roomQuestions.roomId, ids), ...(since ? [gte(roomQuestions.createdAt, since)] : []))).orderBy(desc(roomQuestions.createdAt)).limit(take) : [];
  const ds = want("download") ? await db.select().from(roomEvents).where(and(inArray(roomEvents.roomId, ids), eq(roomEvents.kind, "download"), ...(since ? [gte(roomEvents.at, since)] : []))).orderBy(desc(roomEvents.at)).limit(take) : [];
  const merged = [
    ...vs.map((v) => ({ at: v.startedAt, kind: "visit" as const, v })),
    ...qs.map((q) => ({ at: q.createdAt, kind: "question" as const, q })),
    ...ds.map((d) => ({ at: d.at, kind: "download" as const, d })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());
  const page = merged.slice(ask.offset, ask.offset + ask.limit);

  const people = new Map((await db.select().from(invitees).where(inArray(invitees.roomId, ids))).map((i) => [i.id, i]));
  const person = (id: string) => {
    const i = people.get(id);
    return i ? { id: i.id, name: i.name, email: i.email, company: i.company } : null;
  };
  const visitIds = page.flatMap((e) => (e.kind === "visit" ? [e.v.id] : []));
  const reads = visitIds.length ? await db.select().from(visitItems).where(inArray(visitItems.visitId, visitIds)) : [];
  const parts = visitIds.length ? await db.select().from(visitPages).where(inArray(visitPages.visitId, visitIds)) : [];
  const live = now.getTime() - visitSettings().readingNowMs;
  const reading = await db.select({ roomId: visits.roomId, inviteeId: visits.inviteeId, lastItem: visits.lastItem, lastPart: visits.lastPart, lastBeatAt: visits.lastBeatAt, endedAt: visits.endedAt }).from(visits).where(and(inArray(visits.roomId, ids), gte(visits.lastBeatAt, new Date(live))));
  const keys = new Set<string>([HOME_KEY, ...reads.map((r) => r.itemKey), ...qs.map((q) => q.itemKey), ...ds.flatMap((d) => (d.itemId ? [d.itemId] : [])), ...reading.flatMap((v) => (v.lastItem ? [v.lastItem] : []))]);
  const titles = new Map<string, string>();
  for (const r of seen) for (const [k, t] of await itemTitles(db, r.organisationId, [...keys])) titles.set(k, t);
  // Part titles from each item's published cut; a part no longer in it keeps its id.
  const partTitles = new Map<string, Map<string, string>>();
  const itemKeys = [...new Set([...parts.map((p) => p.itemKey), ...qs.filter((q) => q.part).map((q) => q.itemKey), ...reading.flatMap((v) => (v.lastPart && v.lastItem ? [v.lastItem] : []))])].filter((k) => k !== HOME_KEY);
  if (itemKeys.length) {
    // A room that keeps up names a part as the reader saw it: from the versions its visits recorded (./parts.ts).
    const shown = await shownVersions(db, seen.filter((r) => r.keepsUp === true).map((r) => r.id));
    for (const item of await db.select().from(roomItems).where(inArray(roomItems.id, itemKeys))) {
      const room = byId.get(item.roomId);
      if (!room) continue;
      const known = await openCutParts(db, room, item, await sourceSpaceIds(db, room), shown.get(item.id));
      partTitles.set(item.id, new Map(known.map((p) => [p.id, p.title])));
    }
  }
  const partTitle = (item: string, part: string) => partTitles.get(item)?.get(part) ?? (/^\d+$/.test(part) ? `Page ${part}` : part);

  const answers = await latestReplies(db, page.flatMap((e) => (e.kind === "question" ? [e.q.id] : [])));
  const activity = page.map((e) => {
    if (e.kind === "visit") {
      const v = e.v;
      return {
        kind: "visit",
        at: iso(v.startedAt),
        room_id: v.roomId,
        visit_id: v.id,
        invitee: person(v.inviteeId),
        started_at: iso(v.startedAt),
        last_seen_at: iso(v.lastBeatAt),
        ended_at: iso(v.endedAt),
        reading_now: !v.endedAt && v.lastBeatAt.getTime() > live,
        browser: v.browser,
        seconds: v.seconds,
        items: reads
          .filter((r) => r.visitId === v.id)
          .sort((a, b) => b.seconds - a.seconds)
          .map((r) => ({
            title: titles.get(r.itemKey) ?? "An item since removed",
            item_id: r.itemId,
            version: r.version,
            cut: r.cut,
            seconds: r.seconds,
            depth: Math.round(r.maxDepth * 100) / 100,
            parts: parts.filter((p) => p.visitId === v.id && p.itemKey === r.itemKey).sort((a, b) => b.seconds - a.seconds).map((p) => ({ part: p.part, title: partTitle(r.itemKey, p.part), seconds: p.seconds })),
          })),
      };
    }
    if (e.kind === "question") {
      const q = e.q;
      return {
        kind: "question",
        at: iso(q.createdAt),
        room_id: q.roomId,
        question_id: q.id,
        visit_id: q.visitId,
        invitee: person(q.inviteeId),
        on: titles.get(q.itemKey) ?? "An item since removed",
        part: q.part ? partTitle(q.itemKey, q.part) : null,
        question: q.body,
        // 0045: the latest reply written in the room, and when it was answered (a reply, or marked answered).
        answer: answers.get(q.id) ?? null,
        answered_at: iso(q.answeredAt),
      };
    }
    const d = e.d;
    return { kind: "download", at: iso(d.at), room_id: d.roomId, visit_id: d.visitId, invitee: d.inviteeId ? person(d.inviteeId) : null, item: d.itemId ? (titles.get(d.itemId) ?? "An item since removed") : null };
  });

  const base = env().BASE_URL.replace(/\/+$/, "");
  return {
    rooms: seen.map((r) => ({
      id: r.id,
      name: r.name,
      url: `${base}/rooms/${r.id}/activity`,
      alert_kinds: r.alertKinds,
      slack_channel: r.slackChannel,
      retention_days: r.retentionDays,
      reading_now: reading
        .filter((v) => v.roomId === r.id && !v.endedAt)
        .map((v) => ({ invitee: person(v.inviteeId), on: titles.get(v.lastItem ?? HOME_KEY) ?? null, part: v.lastPart && v.lastItem ? partTitle(v.lastItem, v.lastPart) : null, last_seen_at: iso(v.lastBeatAt) })),
    })),
    activity,
    next_offset: merged.length > ask.offset + ask.limit ? ask.offset + ask.limit : null,
  };
}
