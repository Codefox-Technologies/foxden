/** No browser can say the time for these readers, so times are in `LIBRARY_ROOM_TIME_ZONE`. */
import { and, asc, eq, inArray } from "drizzle-orm";
// The clock, the day and the zone's name as people say it: the words the Fennec contract's room lines use too.
import { fmtDay, fmtTime, zoneName } from "@codefox/shared/contracts/library-fennec.ts";
import type { DbOrTx } from "@/lib/db/client";
import { invitees, roomEvents, roomItems, roomQuestions, rooms, visitItems, visitPages, visits } from "@/lib/db/schema";
import { HOME_KEY, REACHED_SECONDS } from "./track";
import { servedItem } from "./parts";

function span(a: Date, b: Date, zone: string): string {
  return fmtDay(a, zone) === fmtDay(b, zone)
    ? `${fmtDay(a, zone)}, ${fmtTime(a, zone)} to ${fmtTime(b, zone)} ${zoneName(b, zone)}`
    : `${fmtDay(a, zone)}, ${fmtTime(a, zone)} to ${fmtDay(b, zone)}, ${fmtTime(b, zone)} ${zoneName(b, zone)}`;
}

const mins = (s: number) => (s < 60 ? `${s} s` : `${Math.round(s / 60)} min`);

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export async function itemTitles(db: DbOrTx, organisationId: string, keys: readonly string[]): Promise<Map<string, string>> {
  const ids = keys.filter((k) => k !== HOME_KEY);
  const rows = ids.length ? await db.select({ id: roomItems.id, title: roomItems.title }).from(roomItems).where(and(eq(roomItems.organisationId, organisationId), inArray(roomItems.id, ids))) : [];
  const out = new Map(rows.map((r) => [r.id, r.title]));
  out.set(HOME_KEY, "The room's home");
  return out;
}

export function where(item: string, part: string | null | undefined): string {
  return part ? `${item} › ${part}` : item;
}

export async function visitSummary(db: DbOrTx, visitId: string, zone: string): Promise<{ headline: string; lines: string[] } | null> {
  const [row] = await db
    .select({ visit: visits, invitee: invitees, room: rooms })
    .from(visits)
    .innerJoin(invitees, eq(invitees.id, visits.inviteeId))
    .innerJoin(rooms, eq(rooms.id, visits.roomId))
    .where(eq(visits.id, visitId));
  if (!row) return null;
  const { visit, invitee, room } = row;
  const reads = await db.select().from(visitItems).where(eq(visitItems.visitId, visitId)).orderBy(asc(visitItems.firstAt));
  const parts = await db.select().from(visitPages).where(eq(visitPages.visitId, visitId));
  const asked = await db.select().from(roomQuestions).where(eq(roomQuestions.visitId, visitId)).orderBy(asc(roomQuestions.createdAt));
  const downloads = await db.selectDistinct({ itemId: roomEvents.itemId }).from(roomEvents).where(and(eq(roomEvents.visitId, visitId), eq(roomEvents.kind, "download")));
  const titles = await itemTitles(db, room.organisationId, [...reads.map((r) => r.itemKey), ...asked.map((q) => q.itemKey), ...(visit.firstItem ? [visit.firstItem] : [])]);
  const reader = { id: invitee.id, email: invitee.email };
  const partTitles = new Map<string, Map<string, string>>();
  for (const key of new Set([...parts.map((p) => p.itemKey), ...asked.filter((q) => q.part).map((q) => q.itemKey)])) {
    const served = await servedItem(db, room, reader, key);
    partTitles.set(key, new Map((served?.parts ?? []).map((p) => [p.id, p.title])));
  }
  const titleOf = (key: string | null) => (key ? (titles.get(key) ?? "an item since removed") : "the room");
  const total = reads.reduce((n, r) => n + r.seconds, 0);
  const read = reads.filter((r) => r.seconds > 0);
  const items = plural(read.length, "item");
  const lines: string[] = [];
  let headline: string;
  if (!visit.endedAt) {
    headline = `${invitee.name} · reading now`;
    lines.push(`Opened ${room.name} at ${fmtTime(visit.startedAt, zone)} ${zoneName(visit.startedAt, zone)} on ${fmtDay(visit.startedAt, zone)} (${visit.browser}), starting on ${titleOf(visit.firstItem)}.`);
    if (total) lines.push(`So far, as of ${fmtTime(visit.lastBeatAt, zone)}: ${mins(total)} across ${items}:`);
  } else {
    headline = `${invitee.name} · ${mins(total)} read`;
    lines.push(`${span(visit.startedAt, visit.lastBeatAt, zone)} (${visit.browser}).`);
    lines.push(total ? `Read for ${mins(total)} across ${items}:` : "Opened the room; no reading time was recorded.");
  }
  for (const r of read.sort((a, b) => b.seconds - a.seconds)) {
    const known = partTitles.get(r.itemKey) ?? new Map<string, string>();
    const mine = parts.filter((p) => p.itemKey === r.itemKey && p.seconds >= REACHED_SECONDS && p.part !== "locked");
    const pages = [...known.keys()].every((k) => /^\d+$/.test(k));
    const of = known.size && !known.has("locked") ? `, ${mine.length} of ${plural(known.size, pages ? "page" : "section")}` : "";
    const top = mine.sort((a, b) => b.seconds - a.seconds).slice(0, 3).map((p) => known.get(p.part)).filter(Boolean);
    lines.push(`- ${titleOf(r.itemKey)}: ${mins(r.seconds)}${of}, ${Math.round(r.maxDepth * 100)}% down the page${top.length ? ` (most on: ${top.join("; ")})` : ""}`);
  }
  if (downloads.length) lines.push(`Downloaded: ${downloads.map((d) => titleOf(d.itemId ?? HOME_KEY)).join(", ")}`);
  if (asked.length) {
    lines.push("", "Questions asked:");
    for (const q of asked) lines.push(`- "${q.body}" (on ${where(titleOf(q.itemKey), q.part ? partTitles.get(q.itemKey)?.get(q.part) : null)})`);
  }
  return { headline, lines };
}
