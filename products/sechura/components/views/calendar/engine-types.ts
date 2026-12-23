/**
 * The seam between CalendarView and EventCalendar, so tests can pass a fake; ./engine.ts is the real one.
 * Dates are local, the end exclusive.
 */
export interface EngineEvent {
  id: string; title: string; start: Date; end: Date; allDay: boolean;
  startEditable: boolean; durationEditable: boolean; backgroundColor?: string; textColor?: string;
  displayId?: string;
  classNames?: string[];
}
export interface CalendarMountOptions {
  events: EngineEvent[];
  /** A YYYY-MM-DD inside the first month shown. */
  date: string;
  editable: boolean;
  onClick: (id: string) => void;
  /** A drop or resize; resolve false to snap the event back. */
  onChange: (id: string, start: Date, end: Date) => Promise<boolean>;
  /** The visible range changed (navigation or a view switch); `view` is the engine's view name. */
  onRange: (start: Date, end: Date, view: string, title: string) => void;
  /** An empty day was clicked (month view): YYYY-MM-DD and the day's cell, for an add-here affordance. */
  onDayClick?: (day: string, cell: HTMLElement) => void;
  onEventMount: (id: string, el: HTMLElement) => void;
  /**
   * The workspace's first day of the week (0 Sunday) and the time grid's day, in whole hours. Absent: Monday,
   * 06:00 to 21:00 at 08:00.
   */
  firstDay?: number;
  day?: { start: number; end: number; scroll: number };
}
export interface CalendarHandle {
  setEvents(events: EngineEvent[]): void;
  showDay(day: string): void;
  /** The toolbar is Sechura's own; these drive the engine from it. */
  step(dir: -1 | 1): void;
  today(): void;
  setView(view: CalendarViewName): void;
  destroy(): void;
}
export type CalendarViewName = "dayGridMonth" | "timeGridWeek" | "listMonth";
export interface CalendarEngine { mount(el: HTMLElement, options: CalendarMountOptions): CalendarHandle }
