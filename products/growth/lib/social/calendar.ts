import type { Refused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import type { Via } from "@/lib/outward/hold";
import { OUTWARD_SOURCES } from "@/lib/outward/registry";
import type { CalendarItem, CalendarMove, CalendarKind } from "@/lib/outward/types";
import { isZone, wallTimeToUtc, zoneDate } from "@/lib/time/zones";

/**
 * Read from each outward kind's `between` and moved through its `move`, so the page, the tools and Home cannot
 * disagree.
 */

export const CALENDAR_KINDS: ReadonlyArray<{ kind: CalendarKind; label: string }> = [
  { kind: "campaign", label: "Email" },
  { kind: "post", label: "Post" },
  { kind: "blog_post", label: "Blog" },
  { kind: "sequence", label: "Outreach" },
];

export const STATE_GROUPS = {
  draft: { label: "Draft", states: ["draft"] },
  waiting: { label: "Waiting", states: ["waiting"] },
  scheduled: { label: "Scheduled", states: ["scheduled"] },
  out: { label: "Sent or published", states: ["sending", "paused", "sent", "publishing", "published", "partly_published"] },
  failed: { label: "Did not go", states: ["failed", "cancelled"] },
  queue: { label: "In the queue", states: [] },
} as const satisfies Record<string, { label: string; states: readonly string[] }>;
export type StateGroup = keyof typeof STATE_GROUPS;
export const STATE_GROUP_IDS = Object.keys(STATE_GROUPS) as StateGroup[];

export interface CalendarFilter {
  kinds?: readonly CalendarKind[];
  networks?: readonly string[];
  states?: readonly StateGroup[];
  plan?: string;
}

export const CALENDAR_CAP = 500;
export const MAX_RANGE_DAYS = 62;
const DAY_MS = 86_400_000;

export const CALENDAR_COPY = {
  cut: `Showing the first ${CALENDAR_CAP}; narrow the filters to see the rest.`,
  cannotMove: "This cannot be moved.",
  dayPassed: "That day has passed. Choose today or a day to come.",
  timePassed: "That time has passed. Choose a later time, or a day to come.",
  range: `Give a period of at most ${MAX_RANGE_DAYS} days, from before to.`,
} as const;

/** `[from, to)`, oldest first, capped. */
export async function calendarBetween(dbx: DbOrTx, from: Date, to: Date, viewer: User, filter: CalendarFilter = {}): Promise<{ items: CalendarItem[]; cut: boolean }> {
  const kinds = filter.kinds?.length ? new Set(filter.kinds) : null;
  const sources = OUTWARD_SOURCES.filter((s) => s.between && (!kinds || kinds.has(s.kind)));
  const reads = sources.map((s) => s.between!(dbx, from, to, viewer));
  const all = (await Promise.all(reads)).flat();
  const states = filter.states?.length ? new Set<string>(filter.states.flatMap((g) => STATE_GROUPS[g].states)) : null;
  const networks = filter.networks?.length ? new Set(filter.networks) : null;
  const inPlan = filter.plan ? await (await import("@/lib/plans/items")).planThingIds(dbx, filter.plan) : null;
  const queued = filter.states?.includes("queue") ? await (await import("./queue")).queuedIds(dbx, all.filter((i) => i.kind === "post").map((i) => i.id)) : null;
  const items = all
    .filter((i) => !states || states.has(i.state) || (queued !== null && i.kind === "post" && queued.has(i.id)))
    .filter((i) => !networks || (i.networks ?? []).some((n) => networks.has(n)))
    .filter((i) => !inPlan || inPlan.has(`${i.kind}:${i.id}`))
    .sort((a, b) => a.at.getTime() - b.at.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { items: items.slice(0, CALENDAR_CAP), cut: items.length > CALENDAR_CAP };
}

/** Refused when it runs backwards or is too long. */
export function periodOf(from: Date, to: Date): Refused | { from: Date; to: Date } {
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to.getTime() <= from.getTime()) return { error: CALENDAR_COPY.range };
  if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * DAY_MS) return { error: CALENDAR_COPY.range };
  return { from, to };
}

/** A time that has passed is refused before any rule, so a move never means "now". */
export async function moveCalendarItem(db: Db, by: User, kind: string, id: string, to: CalendarMove, via: Via, now: Date = new Date()): Promise<Refused | { item: CalendarItem; said: string | null }> {
  const source = OUTWARD_SOURCES.find((s) => s.kind === kind);
  if (!source?.move) return { error: CALENDAR_COPY.cannotMove };
  if (to.at.getTime() <= now.getTime() + 60_000) {
    if (to.zone && isZone(to.zone)) {
      const day = (d: Date) => { const z = zoneDate(d, to.zone!); return z.year * 10_000 + z.month * 100 + z.day; };
      if (day(to.at) < day(now)) return { error: CALENDAR_COPY.dayPassed };
    }
    return { error: CALENDAR_COPY.timePassed };
  }
  return source.move(db, by, id, to, via);
}

/** In the person's zone. `said` is the sentence for a time that does not happen that day (the clocks go forward). */
export function instantOnDay(day: string, time: string, zone: string): Refused | { at: Date; said: string | null } {
  if (!isZone(zone)) return { error: "Your device did not say its time zone. Reload the page and try again." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { error: "Choose a day and a time." };
  try {
    return wallTimeToUtc(day, time, zone);
  } catch {
    return { error: "Choose a day and a time." };
  }
}
