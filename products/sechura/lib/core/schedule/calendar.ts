import { sql } from "drizzle-orm";
import { one, rows, type Tx } from "@/lib/db/tx";
import type { Id } from "../types";
import type { BoardSchedule } from "./settings";
import { MONDAY_TO_FRIDAY, Workdays, type WorkdaysData } from "./workdays";

/**
 * The board's chosen calendar, else the workspace's default, else Monday to Friday with no holidays. A
 * calendar version is immutable, so it is cached for the process's life.
 */
export interface BoardCalendar { data: WorkdaysData; calendar: { key: string; name: string } | null }

const cache = new Map<Id, WorkdaysData>();

export async function boardCalendar(tx: Tx, workspaceId: Id, schedule: BoardSchedule | null): Promise<BoardCalendar> {
  const v = await one<{ id: Id; key: string; name: string; week: Array<unknown[]> }>(tx, schedule?.calendar
    ? sql`SELECT v.id, c.key, c.name, v.week FROM business_calendar c JOIN business_calendar_version v ON v.calendar_id = c.id AND v.version = c.current_version
          WHERE c.workspace_id = ${workspaceId} AND c.key = ${schedule.calendar} AND c.archived_at IS NULL`
    : sql`SELECT v.id, c.key, c.name, v.week FROM business_calendar c JOIN business_calendar_version v ON v.calendar_id = c.id AND v.version = c.current_version
          WHERE c.workspace_id = ${workspaceId} AND c.is_default AND c.archived_at IS NULL`);
  if (!v) return { data: { week: [...MONDAY_TO_FRIDAY], holidays: [] }, calendar: null };
  let data = cache.get(v.id);
  if (!data) {
    const days = await rows<{ day: string }>(tx, sql`
      SELECT DISTINCT h.day::text AS day FROM holiday h JOIN business_calendar_version v ON v.id = h.calendar_version_id
      WHERE h.calendar_version_id = ${v.id} AND NOT (h.day = ANY(v.excluded_days)) ORDER BY 1`);
    data = { week: Array.from({ length: 7 }, (_, i) => Array.isArray(v.week[i]) && v.week[i]!.length > 0), holidays: days.map((d) => d.day) };
    cache.set(v.id, data);
  }
  return { data, calendar: { key: v.key, name: v.name } };
}

export const workdaysFor = (c: BoardCalendar) => new Workdays(c.data.week, c.data.holidays);
