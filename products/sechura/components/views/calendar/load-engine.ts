import type { CalendarEngine } from "./engine-types";

/**
 * One shared load: the board starts it as soon as it renders a calendar view, so the chunk arrives alongside
 * the view's own.
 */
let loading: Promise<CalendarEngine> | null = null;
export function loadCalendarEngine(): Promise<CalendarEngine> {
  // A load that failed (offline) is dropped, so Try again asks for the chunk afresh.
  loading ??= import("./engine").then((m) => m.calendarEngine).catch((e) => { loading = null; throw e; });
  return loading;
}
