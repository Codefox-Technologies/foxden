/**
 * What a room's owner sees of its visits (design §11.5): who is reading now, a heat view of
 * who read which item and of each item's pages or sections, the questions, and a timeline. Every number in
 * the heat views is the ported `aggregate()` over the raw rows (./aggregate.ts), and nothing else, so the
 * screen, the MCP tool and the old room's sums agree.
 */
import { and, asc, desc, eq, gt, inArray, isNull } from "drizzle-orm";
import { visitSettings } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { invitees, roomEvents, roomItems, roomQuestions, visitItems, visitPages, visits } from "@/lib/db/schema";
import { sourceSpaceIds, type RoomRow } from "@/lib/rooms/rooms";
import { aggregate, type Totals } from "./aggregate";
import { openCutParts, type Part } from "./parts";
import { HOME_KEY } from "./track";
import { itemTitles } from "./words";

export interface Person {
  id: string;
  name: string;
  email: string;
  company: string | null;
  firstSeenAt: Date | null;
  lastSeenAt: Date | null;
  revoked: boolean;
  seconds: number;
  visits: number;
}

export interface ReadingNow {
  visitId: string;
  inviteeId: string;
  name: string;
  item: string;
  part: string | null;
  startedAt: Date;
  lastBeatAt: Date;
  seconds: number;
}

export interface Column {
  key: string;
  title: string;
}

export interface PartHeat {
  item: Column;
  parts: Part[];
  /** Seconds per invitee and part. */
  cells: Map<string, Record<string, number>>;
  max: number;
}

export interface TimelineEntry {
  id: string;
  at: Date;
  kind: "visit" | "download" | "question" | "end" | "accept";
  name: string;
  inviteeId: string | null;
  item: string | null;
  seconds: number | null;
}

export interface Question {
  id: string;
  at: Date;
  inviteeId: string;
  name: string;
  email: string;
  item: string;
  part: string | null;
  body: string;
  /** When it was answered, in the room or marked so (0045); null while it waits. */
  answeredAt: Date | null;
}

export interface RoomActivity {
  readingNow: ReadingNow[];
  people: Person[];
  columns: Column[];
  /** aggregate() over the room's raw rows: invitee, then item key. */
  totals: Map<string, Map<string, Totals>>;
  max: number;
  pages: PartHeat[];
  questions: Question[];
  timeline: TimelineEntry[];
}

/** The raw rows aggregate() folds, for one room: what the heat views are made of, and what tests compare them with. */
export async function rawRows(db: DbOrTx, roomId: string) {
  const items = await db
    .select({ invitee_id: visits.inviteeId, item: visitItems.itemKey, seconds: visitItems.seconds, max_depth: visitItems.maxDepth, last_at: visitItems.lastAt })
    .from(visitItems)
    .innerJoin(visits, eq(visits.id, visitItems.visitId))
    .where(eq(visits.roomId, roomId));
  const parts = await db
    .select({ invitee_id: visits.inviteeId, item: visitPages.itemKey, part: visitPages.part, seconds: visitPages.seconds })
    .from(visitPages)
    .innerJoin(visits, eq(visits.id, visitPages.visitId))
    .where(eq(visits.roomId, roomId));
  return { items: items.map((r) => ({ ...r, last_at: r.last_at.getTime() })), parts };
}

/** The open cut's version numbers each item's visits recorded being shown, by item key. */
export async function shownVersions(db: DbOrTx, roomIds: readonly string[]): Promise<Map<string, number[]>> {
  const out = new Map<string, number[]>();
  if (!roomIds.length) return out;
  const rows = await db
    .selectDistinct({ item: visitItems.itemKey, version: visitItems.version })
    .from(visitItems)
    .innerJoin(visits, eq(visits.id, visitItems.visitId))
    .where(and(inArray(visits.roomId, [...roomIds]), eq(visitItems.cut, "open")));
  for (const r of rows) if (r.version !== null) out.set(r.item, [...(out.get(r.item) ?? []), r.version]);
  return out;
}

/** The room events the timeline shows, by their stored kind. Accepting the room's terms (an NDA) is one (gate/visit.ts). */
const TIMELINE_KINDS: Record<string, TimelineEntry["kind"]> = { visit: "visit", download: "download", question: "question", end: "end", "gate.accepted": "accept" };

export async function roomActivity(db: DbOrTx, room: RoomRow, now = new Date(), opts: { timeline?: number } = {}): Promise<RoomActivity> {
  const raw = await rawRows(db, room.id);
  const totals = aggregate(raw.items, raw.parts);

  const people = await db.select().from(invitees).where(eq(invitees.roomId, room.id)).orderBy(asc(invitees.createdAt));
  const visitCounts = new Map<string, number>();
  for (const v of await db.select({ inviteeId: visits.inviteeId }).from(visits).where(eq(visits.roomId, room.id))) visitCounts.set(v.inviteeId, (visitCounts.get(v.inviteeId) ?? 0) + 1);
  const peopleOut: Person[] = people
    .map((p) => ({
      id: p.id,
      name: p.name,
      email: p.email,
      company: p.company,
      firstSeenAt: p.firstSeenAt,
      lastSeenAt: p.lastSeenAt,
      revoked: !!p.revokedAt,
      seconds: [...(totals.get(p.id)?.values() ?? [])].reduce((n, c) => n + c.seconds, 0),
      visits: visitCounts.get(p.id) ?? 0,
    }))
    // Those who read most first; nobody yet, in the order they were invited.
    .sort((a, b) => b.seconds - a.seconds);
  const names = new Map(people.map((p) => [p.id, p.name]));

  const items = await db.select().from(roomItems).where(and(eq(roomItems.roomId, room.id), isNull(roomItems.removedAt))).orderBy(asc(roomItems.position));
  const read = new Set(raw.items.map((r) => r.item));
  const removedTitles = await itemTitles(db, room.organisationId, [...read]);
  const columns: Column[] = [
    ...(read.has(HOME_KEY) ? [{ key: HOME_KEY, title: removedTitles.get(HOME_KEY)! }] : []),
    ...items.map((i) => ({ key: i.id, title: i.title })),
    // Read before it was removed from the room: kept, so the record is whole.
    ...[...read].filter((k) => k !== HOME_KEY && !items.some((i) => i.id === k)).map((k) => ({ key: k, title: `${removedTitles.get(k) ?? "An item"} (removed)` })),
  ];
  let max = 0;
  for (const byItem of totals.values()) for (const c of byItem.values()) max = Math.max(max, c.seconds);

  const sources = await sourceSpaceIds(db, room);
  // The versions each item's readers were shown: a room that keeps up names its parts from those (./parts.ts).
  const shown = room.keepsUp === true ? await shownVersions(db, [room.id]) : new Map<string, number[]>();
  const pages: PartHeat[] = [];
  for (const item of items) {
    const recorded = raw.parts.filter((p) => p.item === item.id);
    if (!recorded.length) continue;
    const known = await openCutParts(db, room, item, sources, shown.get(item.id));
    const ids = new Set(known.map((p) => p.id));
    const parts = [...known, ...[...new Set(recorded.map((p) => p.part))].filter((id) => !ids.has(id)).map((id) => ({ id, title: id === "locked" ? "Not open yet" : id }))];
    const cells = new Map<string, Record<string, number>>();
    let top = 0;
    for (const [inviteeId, byItem] of totals) {
      const c = byItem.get(item.id);
      if (!c || !Object.keys(c.parts).length) continue;
      cells.set(inviteeId, c.parts);
      top = Math.max(top, ...Object.values(c.parts));
    }
    pages.push({ item: { key: item.id, title: item.title }, parts, cells, max: top });
  }

  const titles = await itemTitles(db, room.organisationId, [...columns.map((c) => c.key)]);
  const live = await db
    .select()
    .from(visits)
    .where(and(eq(visits.roomId, room.id), isNull(visits.endedAt), gt(visits.lastBeatAt, new Date(now.getTime() - visitSettings().readingNowMs))))
    .orderBy(desc(visits.lastBeatAt));
  const partTitles = new Map(pages.map((p) => [p.item.key, new Map(p.parts.map((x) => [x.id, x.title]))]));
  const readingNow: ReadingNow[] = live.map((v) => ({
    visitId: v.id,
    inviteeId: v.inviteeId,
    name: names.get(v.inviteeId) ?? "Someone",
    item: titles.get(v.lastItem ?? HOME_KEY) ?? "an item",
    part: v.lastPart ? (partTitles.get(v.lastItem ?? "")?.get(v.lastPart) ?? v.lastPart) : null,
    startedAt: v.startedAt,
    lastBeatAt: v.lastBeatAt,
    seconds: v.seconds,
  }));

  const asked = await db.select().from(roomQuestions).where(eq(roomQuestions.roomId, room.id)).orderBy(desc(roomQuestions.createdAt)).limit(200);
  const emails = new Map(people.map((p) => [p.id, p.email]));
  const questions: Question[] = asked.map((q) => ({
    id: q.id,
    at: q.createdAt,
    inviteeId: q.inviteeId,
    name: names.get(q.inviteeId) ?? "Someone",
    email: emails.get(q.inviteeId) ?? "",
    item: titles.get(q.itemKey) ?? removedTitles.get(q.itemKey) ?? "an item",
    part: q.part ? (partTitles.get(q.itemKey)?.get(q.part) ?? q.part) : null,
    body: q.body,
    answeredAt: q.answeredAt,
  }));

  const events = await db
    .select()
    .from(roomEvents)
    .where(and(eq(roomEvents.roomId, room.id), inArray(roomEvents.kind, [...Object.keys(TIMELINE_KINDS)])))
    .orderBy(desc(roomEvents.at), desc(roomEvents.id))
    .limit(opts.timeline ?? 60);
  const timeline: TimelineEntry[] = events.map((e) => ({
    id: e.id,
    at: e.at,
    kind: TIMELINE_KINDS[e.kind]!,
    name: (e.inviteeId && names.get(e.inviteeId)) || "Someone",
    inviteeId: e.inviteeId,
    item: e.kind === "end" || e.kind === "gate.accepted" ? null : e.itemId ? (titles.get(e.itemId) ?? removedTitles.get(e.itemId) ?? null) : e.kind === "visit" ? titles.get(HOME_KEY)! : null,
    seconds: e.kind === "end" && typeof e.data?.seconds === "number" ? e.data.seconds : null,
  }));

  return { readingNow, people: peopleOut, columns, totals, max, pages, questions, timeline };
}
