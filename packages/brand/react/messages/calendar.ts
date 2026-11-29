/** The words of the meeting calendar views (CalendarViews): LocaleProvider's
 * messages.calendar. A function receives what it must place in the sentence,
 * so a translation can reorder or pluralise it. Dates and times reach it
 * already formatted in the provider's locale. */
export interface CalendarMessages {
  /** An all-day event's time, and the label of the all-day row. */
  allDay: string;
  /** A timed event's span, given its start and end times. */
  timeRange: (start: string, end: string) => string;
  /** The legend's accessible name. */
  eventKinds: string;
  /** A cancelled event's line in its details. */
  cancelled: string;
  /** An event's accessible name: its title, kind and time, the outcome word when there is one, and whether it was cancelled. */
  eventSaid: (title: string, kind: string, time: string, outcome: string | undefined, cancelled: boolean) => string;
  /** An event's tooltip: its title, time and outcome word when there is one. */
  eventTitle: (title: string, time: string, outcome?: string) => string;
  /** The date and time line in an event's details. */
  eventWhen: (date: string, time: string) => string;
  /** The overflow button's visible text, given how many events it holds. */
  moreShort: (count: number) => string;
  /** The overflow button's accessible name, given the count and the day. */
  moreEvents: (count: number, date: string) => string;
  /** The overflow list's accessible name, given the day. */
  moreEventsOn: (date: string) => string;
  /** The week and day views' empty line; an empty prop replaces it. */
  noMeetingsInRange: string;
  /** The month view's empty line; an empty prop replaces it. */
  noMeetingsThisMonth: string;
  /** The week and day views' name; a label prop replaces it. */
  meetingCalendar: string;
  /** The month view's name; a label prop replaces it. */
  monthCalendar: string;
  /** The agenda's name; a label prop replaces it. */
  meetingAgenda: string;
  loadingMeetings: string;
  /** The hourly grid's region name, given the view's name and the time zone. */
  hourlySchedule: (label: string, timeZone: string) => string;
  /** A day's all-day row name, given the day. */
  allDayOn: (date: string) => string;
  /** The now line's accessible name, given the time. */
  nowAt: (time: string) => string;
  /** The month table's caption, given the view's name, the month's first day and the time zone. */
  monthCaption: (label: string, month: string, timeZone: string) => string;
  /** An agenda day's heading, given the weekday and the date. */
  agendaDay: (weekday: string, date: string) => string;
}

/** The English words, exactly as the library wrote them before they moved here. */
export const CALENDAR_MESSAGES: CalendarMessages = {
  allDay: 'All day',
  timeRange: (start, end) => `${start} to ${end}`,
  eventKinds: 'Event kinds',
  cancelled: 'Cancelled',
  eventSaid: (title, kind, time, outcome, cancelled) => `${title}, ${kind}, ${time}${outcome ? `, ${outcome}` : ''}${cancelled ? ', cancelled' : ''}`,
  eventTitle: (title, time, outcome) => `${title}, ${time}${outcome ? `, ${outcome}` : ''}`,
  eventWhen: (date, time) => `${date}, ${time}`,
  moreShort: count => `+${count} more`,
  moreEvents: (count, date) => `${count} more ${count === 1 ? 'event' : 'events'} on ${date}`,
  moreEventsOn: date => `More events on ${date}`,
  noMeetingsInRange: 'No meetings in this range.',
  noMeetingsThisMonth: 'No meetings this month.',
  meetingCalendar: 'Meeting calendar',
  monthCalendar: 'Month calendar',
  meetingAgenda: 'Meeting agenda',
  loadingMeetings: 'Loading meetings…',
  hourlySchedule: (label, timeZone) => `${label}, hourly schedule in ${timeZone}`,
  allDayOn: date => `${date}, all day`,
  nowAt: time => `Now, ${time}`,
  monthCaption: (label, month, timeZone) => `${label}, ${month}, ${timeZone}`,
  agendaDay: (weekday, date) => `${weekday} ${date}`,
};
