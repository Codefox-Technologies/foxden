import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { one, rows, toDate, type Tx } from "@/lib/db/tx";
import { DomainError } from "../errors";
import { todayIn } from "../query/list";
import { resourceBookings, type ResourceBooking } from "./bookings";
import { personTimeEntries, type PersonTimeEntry, type Totals } from "./entries";
import { DEFAULT_WEEK_START, isWeekStart, startOfWeek, type WeekStart } from "../workspace/clock";

/** In the WORKSPACE's timezone, from its first day of the week. Only records the actor can read contribute. */
export interface WeekDay extends Totals { date: string; entries: PersonTimeEntry[] }
export interface MyWeek extends Totals {
  weekStart: string; timezone: string; days: WeekDay[];
  /** So the page knows which week is this one. */
  firstDay: WeekStart;
  running: PersonTimeEntry[];
  bookings: ResourceBooking[];
  prev: string; next: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const addDays = (date: string, n: number) => new Date(new Date(`${date}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);

export async function myWeek(tx: Tx, actor: Actor, input: { weekStart?: string; now?: Date } = {}): Promise<MyWeek> {
  const ws = await one<{ timezone: string; week_start: string }>(tx, sql`SELECT timezone, week_start FROM workspace WHERE id = ${actor.principal.workspaceId}`);
  const timezone = ws!.timezone;
  const firstDay = isWeekStart(ws!.week_start) ? ws!.week_start : DEFAULT_WEEK_START;
  if (input.weekStart !== undefined && (!DATE_RE.test(input.weekStart) || Number.isNaN(new Date(`${input.weekStart}T00:00:00Z`).getTime())))
    throw new DomainError("validation", "The week must be a date (YYYY-MM-DD).", { field: "week" });
  const weekStart = startOfWeek(input.weekStart ?? todayIn(timezone, input.now), firstDay);
  // As instants: Postgres does the zone maths, so it is DST-safe.
  const bounds = (await rows<{ at: unknown }>(tx, sql`
    SELECT ((${weekStart}::date + n)::timestamp AT TIME ZONE ${timezone}) AS at FROM generate_series(0, 7) AS n ORDER BY n`))
    .map((b) => toDate(b.at)!);
  const scope = await loadAccessScope(tx, actor);
  const me = actor.principal.id;
  const { entries, totalS, billableS } = await personTimeEntries(tx, actor, { principalId: me, from: bounds[0]!, to: bounds[7]! }, scope);
  const days: WeekDay[] = [];
  for (let i = 0; i < 7; i++) {
    const inDay = entries.filter((e) => e.startedAt >= bounds[i]! && e.startedAt < bounds[i + 1]!);
    const done = inDay.filter((e) => e.durationS !== null);
    days.push({
      date: addDays(weekStart, i), entries: inDay,
      totalS: done.reduce((n, e) => n + e.durationS!, 0),
      billableS: done.filter((e) => e.billable).reduce((n, e) => n + e.durationS!, 0),
    });
  }
  // Running timers started before this week still belong on the page.
  const running = (await personTimeEntries(tx, actor, { principalId: me, running: true }, scope)).entries;
  const bookings = await resourceBookings(tx, actor, { resource: { principalId: me }, from: bounds[0]!, to: bounds[7]! }, scope);
  return { weekStart, timezone, firstDay, days, totalS, billableS, running, bookings, prev: addDays(weekStart, -7), next: addDays(weekStart, 7) };
}
