/**
 * How a visit is put into words where no browser can say the time for its reader (design §9, §11.5):
 * a visit's summary in its owner's inbox, an alert's mail, its Slack line. Ported from
 * the old data room's `noteBody` (`tools/data-room/lib/app.mjs`), so the lines read as they did: "reading
 * now" while it runs, then when it began and ended, how long, on what, most on which parts, downloads and
 * questions. Times are in the operator's zone (`LIBRARY_ROOM_TIME_ZONE`), named as people say it ("SAST",
 * "BST"), and a visit across midnight names both days.
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { invitees, roomEvents, roomItems, roomQuestions, rooms, visitItems, visitPages, visits } from "@/lib/db/schema";
import { HOME_KEY, REACHED_SECONDS } from "./track";
import { servedItem } from "./parts";

export const fmtTime = (at: Date, zone: string) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hour12: false }).format(at);
export const fmtDay = (at: Date, zone: string) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(at);

/** Locales whose short names for a zone people use ("SAST", "AEST", "IST"), tried in turn; "GMT+2" is the last resort. */
const NAMING = ["en-GB", "en-US", "en-ZA", "en-AU", "en-IN", "en-NZ", "en-CA", "en-IE", "en-SG"];

/** The zone's short name at that moment, as people there say it. */
export function zoneName(at: Date, zone: string): string {
  let fallback: string | null = null;
  for (const locale of NAMING) {
    const name = new Intl.DateTimeFormat(locale, { timeZone: zone, timeZoneName: "short" }).formatToParts(at).find((p) => p.type === "timeZoneName")?.value;
    if (!name) continue;
    fallback ??= name;
    if (!/^(GMT|UTC)[+-−]/.test(name)) return name;
  }
  return fallback ?? zone;
}

/** "Mon, 5 Oct 2026, 07:34 to 07:46 SAST", with the second day when the visit crossed midnight. */
export function span(a: Date, b: Date, zone: string): string {
  return fmtDay(a, zone) === fmtDay(b, zone)
    ? `${fmtDay(a, zone)}, ${fmtTime(a, zone)} to ${fmtTime(b, zone)} ${zoneName(b, zone)}`
    : `${fmtDay(a, zone)}, ${fmtTime(a, zone)} to ${fmtDay(b, zone)}, ${fmtTime(b, zone)} ${zoneName(b, zone)}`;
}

/** "45 s", "6 min". */
export const mins = (s: number) => (s < 60 ? `${s} s` : `${Math.round(s / 60)} min`);

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** An item's title in words: the home, or the item as the room names it now. */
export async function itemTitles(db: DbOrTx, organisationId: string, keys: readonly string[]): Promise<Map<string, string>> {
  const ids = keys.filter((k) => k !== HOME_KEY);
  const rows = ids.length ? await db.select({ id: roomItems.id, title: roomItems.title }).from(roomItems).where(and(eq(roomItems.organisationId, organisationId), inArray(roomItems.id, ids))) : [];
  const out = new Map(rows.map((r) => [r.id, r.title]));
  out.set(HOME_KEY, "The room's home");
  return out;
}

/** "The deck › Page 3", or the item alone. */
export function where(item: string, part: string | null | undefined): string {
  return part ? `${item} › ${part}` : item;
}

/**
 * The one summary of a visit: live while it runs ("reading now", so far), a record once it is over. The
 * inbox entry about the visit is rewritten with it (at most every `LIBRARY_ROOM_PROGRESS_MINUTES` while it
 * is read, and once when it ends), so its owner reads one entry per visit, never one per beat.
 */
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
  // The same list while reading and once it is over, longest first.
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
