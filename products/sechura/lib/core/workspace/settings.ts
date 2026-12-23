import { isCurrency } from "../fields/currency";
import { sql } from "drizzle-orm";
import { isTimeZone } from "@codefox/shared/time/zone.ts";
import { one, type Tx } from "@/lib/db/tx";
import { DomainError } from "../errors";
import type { Id } from "../types";
import { DEFAULT_CLOCK, isWeekStart, type ClientClock, type WeekStart, type WorkingWeek } from "./clock";

/**
 * Changed only through the `update_workspace` change-set op. Working hours are not a column: they are the
 * default business calendar's, read here so every consumer takes them from one place.
 */
export interface WorkspaceSettings {
  name: string;
  timezone: string;
  locale: string;
  weekStart: WeekStart;
  currency: string;
  linkExpiryDays: number;
  /** The default business calendar's key and week, or null when there is none. */
  hours: { calendar: string; name: string; week: WorkingWeek } | null;
}

export async function readWorkspaceSettings(tx: Tx, workspaceId: Id): Promise<WorkspaceSettings> {
  const r = await one<{ name: string; timezone: string; locale: string; week_start: string; currency: string; link_expiry_days: number; cal_key: string | null; cal_name: string | null; week: WorkingWeek | null }>(tx, sql`
    SELECT w.name, w.timezone, w.locale, w.week_start, w.currency, w.link_expiry_days, c.key AS cal_key, c.name AS cal_name, v.week
    FROM workspace w
    LEFT JOIN business_calendar c ON c.workspace_id = w.id AND c.is_default AND c.archived_at IS NULL
    LEFT JOIN business_calendar_version v ON v.calendar_id = c.id AND v.version = c.current_version
    WHERE w.id = ${workspaceId}`);
  if (!r) throw new DomainError("not_found", "There's no such workspace.");
  return {
    name: r.name, timezone: r.timezone, locale: r.locale,
    weekStart: isWeekStart(r.week_start) ? r.week_start : DEFAULT_CLOCK.weekStart,
    currency: r.currency, linkExpiryDays: r.link_expiry_days,
    hours: r.cal_key && r.week ? { calendar: r.cal_key, name: r.cal_name ?? r.cal_key, week: r.week } : null,
  };
}

export async function readClientClock(tx: Tx, workspaceId: Id): Promise<ClientClock> {
  const s = await readWorkspaceSettings(tx, workspaceId);
  return { timezone: s.timezone, weekStart: s.weekStart, currency: s.currency, hours: s.hours?.week ?? null };
}

export async function readWeekStart(tx: Tx, workspaceId: Id): Promise<WeekStart> {
  const r = await one<{ week_start: string }>(tx, sql`SELECT week_start FROM workspace WHERE id = ${workspaceId}`);
  return r && isWeekStart(r.week_start) ? r.week_start : DEFAULT_CLOCK.weekStart;
}

/** The default calendar's week (working hours), or null. */
export async function readWorkingWeek(tx: Tx, workspaceId: Id): Promise<WorkingWeek | null> {
  const r = await one<{ week: WorkingWeek }>(tx, sql`
    SELECT v.week FROM business_calendar c JOIN business_calendar_version v ON v.calendar_id = c.id AND v.version = c.current_version
    WHERE c.workspace_id = ${workspaceId} AND c.is_default AND c.archived_at IS NULL`);
  return r?.week ?? null;
}

const invalid = (m: string) => new DomainError("validation", m);

export { isCurrency };

export interface UpdateWorkspaceSet { name?: string; timezone?: string; weekStart?: string; currency?: string; linkExpiryDays?: number }

export async function applyUpdateWorkspace(tx: Tx, workspaceId: Id, set: UpdateWorkspaceSet): Promise<void> {
  if (set.timezone !== undefined && !isTimeZone(set.timezone)) throw invalid(`${set.timezone} isn't a timezone. Use a name like Europe/London or America/New_York.`);
  if (set.weekStart !== undefined && !isWeekStart(set.weekStart)) throw invalid("A week starts on a weekday: sun, mon, tue, wed, thu, fri or sat.");
  if (set.currency !== undefined && !isCurrency(set.currency)) throw invalid(`${set.currency} isn't a currency code. Use three capital letters, such as GBP, EUR or USD.`);
  await tx.execute(sql`
    UPDATE workspace SET
      name = COALESCE(${set.name ?? null}, name),
      timezone = COALESCE(${set.timezone ?? null}, timezone),
      week_start = COALESCE(${set.weekStart ?? null}, week_start),
      currency = COALESCE(${set.currency ?? null}, currency),
      link_expiry_days = COALESCE(${set.linkExpiryDays ?? null}::int, link_expiry_days)
    WHERE id = ${workspaceId}`);
}
