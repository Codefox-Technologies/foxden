/** The locale, time zone, reading direction and words the den library uses
 * when nobody has said otherwise. Server-safe: no React and no browser, so a
 * server component, a pure helper and a test can all import it. Every default
 * reproduces what the library rendered before the locale context existed, so
 * a product without a LocaleProvider renders exactly as it did.
 */
import { CHARTS_MESSAGES, type ChartsMessages } from './messages/charts.ts';
import { CALENDAR_MESSAGES, type CalendarMessages } from './messages/calendar.ts';
import { BOARD_MESSAGES, type BoardMessages } from './messages/board.ts';
import { EDITOR_MESSAGES, type EditorMessages } from './messages/editor.ts';
import { VERSIONS_MESSAGES, type VersionsMessages } from './messages/versions.ts';
import { CONVERSATION_MESSAGES, type ConversationMessages } from './messages/conversation.ts';
import { NOTIFICATIONS_MESSAGES, type NotificationsMessages } from './messages/notifications.ts';
import { FEEDBACK_MESSAGES, type FeedbackMessages } from './messages/feedback.ts';
import { TIME_MESSAGES, type TimeMessages } from './messages/time.ts';
import { MEDIA_MESSAGES, type MediaMessages } from './messages/media.ts';
import { PALETTE_MESSAGES, type PaletteMessages } from './messages/palette.ts';
import { KEYS_MESSAGES, type KeysMessages } from './messages/keys.ts';
import { OVERLAYS_MESSAGES, type OverlaysMessages } from './messages/overlays.ts';
import { ERRORS_MESSAGES, type ErrorsMessages } from './messages/errors.ts';
import { COPY_MESSAGES, type CopyMessages } from './messages/copy.ts';
import { FOX_MESSAGES, type FoxMessages } from './messages/fox.ts';
import { FILES_MESSAGES, type FilesMessages } from './messages/files.ts';
import { FORMS_MESSAGES, type FormsMessages } from './messages/forms.ts';
import { PICKERS_MESSAGES, type PickersMessages } from './messages/pickers.ts';
import { LISTS_MESSAGES, type ListsMessages } from './messages/lists.ts';
import { NAVIGATION_MESSAGES, type NavigationMessages } from './messages/navigation.ts';
import { LAYOUT_MESSAGES, type LayoutMessages } from './messages/layout.ts';
import { TABLE_MESSAGES, type TableMessages } from './messages/table.ts';
import { PEOPLE_MESSAGES, type PeopleMessages } from './messages/people.ts';
import { SIGN_IN_MESSAGES, type SignInMessages } from './messages/signIn.ts';
import { RAIL_MESSAGES, type RailMessages } from './messages/rail.ts';
import { FILTER_MESSAGES, type FilterMessages } from './messages/filter.ts';
import { PDF_MESSAGES, type PdfMessages } from './messages/pdf.ts';
import { WORK_MESSAGES, type WorkMessages } from './messages/work.ts';

export type LocaleDirection = 'ltr' | 'rtl';

/** The house format: every den component formats in en-GB unless told otherwise. */
export const HOUSE_LOCALE = 'en-GB';

/** For machine reads only: Intl output that is read back as numbers (an ISO day
 * from formatToParts, an editable decimal). It never follows the viewer, because
 * ar-EG would hand back Arabic-Indic digits and Number() would read NaN. */
export const DIGITS_LOCALE = 'en-GB';

/** Scripts written right to left, by their ISO 15924 code. */
const RTL_SCRIPTS = new Set(['Adlm', 'Arab', 'Hebr', 'Mand', 'Mend', 'Nkoo', 'Rohg', 'Samr', 'Syrc', 'Thaa', 'Yezi']);
/** Languages whose usual script is right to left, for an engine that cannot maximise a tag. */
const RTL_LANGUAGES = new Set(['ar', 'arc', 'ckb', 'dv', 'fa', 'he', 'iw', 'ks', 'ku', 'nqo', 'ps', 'sd', 'syr', 'ug', 'ur', 'yi']);

/** The reading direction of a BCP 47 locale, from its likely script, so it is
 * the same answer in every engine ("ar" and "ur-PK" are rtl, "ku-Latn" is not). */
export function localeDirection(locale: string): LocaleDirection {
  try {
    const parsed = new Intl.Locale(locale);
    const script = parsed.script ?? parsed.maximize().script;
    if (script) return RTL_SCRIPTS.has(script) ? 'rtl' : 'ltr';
    return RTL_LANGUAGES.has(parsed.language) ? 'rtl' : 'ltr';
  } catch {
    return 'ltr';
  }
}

/** The first day of a locale's week, 0 (Sunday) to 6, from the engine's week
 * data: Monday in en-GB, Sunday in en-US, Saturday in ar-EG. Monday where the
 * engine has none. */
export function localeWeekStart(locale: string): number {
  try {
    const parsed = new Intl.Locale(locale) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
    const first = (parsed.getWeekInfo?.() ?? parsed.weekInfo)?.firstDay;
    return first ? first % 7 : 1;
  } catch {
    return 1;
  }
}

/** A horizontal arrow key as the reading direction means it: under rtl the row
 * runs from the right, so ArrowLeft moves forward and ArrowRight moves back. */
export function logicalKey(key: string, direction: LocaleDirection = 'ltr'): string {
  if (direction !== 'rtl') return key;
  return key === 'ArrowLeft' ? 'ArrowRight' : key === 'ArrowRight' ? 'ArrowLeft' : key;
}

/** The viewer's own IANA time zone, read from the engine. */
export function viewerTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** The date family's own words: Calendar, the date, time and range fields and
 * the period picker. A function receives what it must place in the sentence,
 * already formatted, so a translation can reorder or pluralise it. */
export interface DateMessages {
  previousMonth: string;
  nextMonth: string;
  /** Live heading for several months at once. */
  monthSpan: (first: string, last: string) => string;
  /** A day's accessible name when it cannot be picked. */
  unavailableDay: (day: string) => string;
  today: string;
  rangeDays: (count: number) => string;
  chooseStartDate: string;
  chooseEndDate: string;
  rangeEndUnavailable: string;
  dateUnavailable: string;
  clearDate: string;
  clearTime: string;
  chooseDate: string;
  timePlaceholder: string;
  /** The typed-date error, given an example in the field's own format. */
  dateExample: (example: string) => string;
  dateOnOrAfter: (min: string) => string;
  dateOnOrBefore: (max: string) => string;
  timeExample: string;
  timeAtOrAfter: (min: string) => string;
  timeAtOrBefore: (max: string) => string;
  dateRange: string;
  datePresets: string;
  rangeFrom: string;
  rangeTo: string;
  rangeUnavailable: string;
  dateAndTime: string;
  time: string;
  /** The business clock under a date and time, given the zone with spaces for underscores. */
  clockHint: (zone: string) => string;
  period: string;
  moreChoices: (label: string) => string;
  more: string;
  customPeriod: string;
  /** The reporting period's first and last days, already formatted, and its length in days. */
  periodSummary: (from: string, to: string, days: number) => string;
  /** Preset names by preset identifier. */
  periods: Record<string, string>;
}
/** Every family's words, one namespace per family. The dates live in this
 * file; every other family's interface and English words live in
 * react/messages/<family>.ts. */
export interface DenMessages {
  dates: DateMessages;
  charts: ChartsMessages;
  calendar: CalendarMessages;
  board: BoardMessages;
  editor: EditorMessages;
  versions: VersionsMessages;
  conversation: ConversationMessages;
  notifications: NotificationsMessages;
  feedback: FeedbackMessages;
  time: TimeMessages;
  media: MediaMessages;
  palette: PaletteMessages;
  keys: KeysMessages;
  overlays: OverlaysMessages;
  errors: ErrorsMessages;
  copy: CopyMessages;
  fox: FoxMessages;
  files: FilesMessages;
  forms: FormsMessages;
  pickers: PickersMessages;
  lists: ListsMessages;
  navigation: NavigationMessages;
  layout: LayoutMessages;
  table: TableMessages;
  people: PeopleMessages;
  signIn: SignInMessages;
  rail: RailMessages;
  filter: FilterMessages;
  pdf: PdfMessages;
  work: WorkMessages;
}
/** What a LocaleProvider may override: any family, any subset of its words. */
export type MessageOverrides = { [Family in keyof DenMessages]?: Partial<DenMessages[Family]> };

export const DATE_MESSAGES: DateMessages = {
  previousMonth: 'Previous month',
  nextMonth: 'Next month',
  monthSpan: (first, last) => `${first} to ${last}`,
  unavailableDay: day => `${day}, unavailable`,
  today: 'Today',
  rangeDays: count => `${count} ${count === 1 ? 'day' : 'days'}`,
  chooseStartDate: 'Choose a start date',
  chooseEndDate: 'Choose an end date',
  rangeEndUnavailable: 'This range includes an unavailable date. Choose another end date.',
  dateUnavailable: 'This date is unavailable. Choose another date.',
  clearDate: 'Clear date',
  clearTime: 'Clear time',
  chooseDate: 'Choose date',
  timePlaceholder: 'hh:mm',
  dateExample: example => `Use a date like ${example}`,
  dateOnOrAfter: min => `Choose a date on or after ${min}`,
  dateOnOrBefore: max => `Choose a date on or before ${max}`,
  timeExample: 'Use a 24-hour time like 09:30',
  timeAtOrAfter: min => `Choose a time at or after ${min}`,
  timeAtOrBefore: max => `Choose a time at or before ${max}`,
  dateRange: 'Date range',
  datePresets: 'Date presets',
  rangeFrom: 'From',
  rangeTo: 'To',
  rangeUnavailable: 'This range includes an unavailable date. Choose another range.',
  dateAndTime: 'Date and time',
  time: 'Time',
  clockHint: zone => `24-hour clock · ${zone}`,
  period: 'Period',
  moreChoices: label => `${label}: more choices`,
  more: 'More',
  customPeriod: 'Custom period',
  periodSummary: (from, to, days) => `${from} to ${to} · ${days} ${days === 1 ? 'day' : 'days'}`,
  periods: {
    today: 'Today', this_week: 'This week', last_7_days: 'Last 7 days', last_30_days: 'Last 30 days',
    this_month: 'This month', last_month: 'Last month', this_quarter: 'This quarter', last_quarter: 'Last quarter',
    this_year: 'This year', custom: 'Custom',
  },
};
export const EN_MESSAGES: DenMessages = {
  dates: DATE_MESSAGES,
  charts: CHARTS_MESSAGES,
  calendar: CALENDAR_MESSAGES,
  board: BOARD_MESSAGES,
  editor: EDITOR_MESSAGES,
  versions: VERSIONS_MESSAGES,
  conversation: CONVERSATION_MESSAGES,
  notifications: NOTIFICATIONS_MESSAGES,
  feedback: FEEDBACK_MESSAGES,
  time: TIME_MESSAGES,
  media: MEDIA_MESSAGES,
  palette: PALETTE_MESSAGES,
  keys: KEYS_MESSAGES,
  overlays: OVERLAYS_MESSAGES,
  errors: ERRORS_MESSAGES,
  copy: COPY_MESSAGES,
  fox: FOX_MESSAGES,
  files: FILES_MESSAGES,
  forms: FORMS_MESSAGES,
  pickers: PICKERS_MESSAGES,
  lists: LISTS_MESSAGES,
  navigation: NAVIGATION_MESSAGES,
  layout: LAYOUT_MESSAGES,
  table: TABLE_MESSAGES,
  people: PEOPLE_MESSAGES,
  signIn: SIGN_IN_MESSAGES,
  rail: RAIL_MESSAGES,
  filter: FILTER_MESSAGES,
  pdf: PDF_MESSAGES,
  work: WORK_MESSAGES,
};

const isPlain = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
/** Lays overrides over a base, family by family and key by key, so a partial
 * dictionary keeps every word it does not name (nested records such as
 * `periods` merge too). The base is never mutated. */
export function mergeMessages(base: DenMessages, overrides: MessageOverrides = {}): DenMessages {
  const merge = (into: Record<string, unknown>, from: Record<string, unknown>): Record<string, unknown> => {
    const out = { ...into };
    for (const [key, value] of Object.entries(from)) {
      if (value === undefined) continue;
      out[key] = isPlain(value) && isPlain(into[key]) ? merge(into[key] as Record<string, unknown>, value) : value;
    }
    return out;
  };
  return merge(base as unknown as Record<string, unknown>, overrides as Record<string, unknown>) as unknown as DenMessages;
}

/** What useLocale() returns. timeZone is undefined until someone names one:
 * each component then keeps its own documented default. */
export interface LocaleSettings {
  locale: string;
  direction: LocaleDirection;
  timeZone?: string;
  messages: DenMessages;
}
/** The settings without a provider: en-GB, left to right, no zone, English words. */
export const DEFAULT_LOCALE: LocaleSettings = { locale: HOUSE_LOCALE, direction: 'ltr', timeZone: undefined, messages: EN_MESSAGES };
