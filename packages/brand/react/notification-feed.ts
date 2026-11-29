import { DIGITS_LOCALE, HOUSE_LOCALE } from "./locale-defaults.ts";
import { NOTIFICATIONS_MESSAGES, type NotificationsMessages } from "./messages/notifications.ts";
import type { StatusTone } from "./vocabulary.ts";
/**
 * The pure half of the suite's notification panel (Notifications.tsx): which
 * day heading a row sits under, which rows a tab shows, and what the badge
 * says. React-free, so tests/notification-feed.test.mjs reads it in Node.
 *
 * Every product that keeps an in-app feed (Corsac, Library, Pulse) maps its
 * own rows onto `NotificationItem` and hands them to the panel; the feed's
 * storage and its API stay in the product, and a polled feed's browser half
 * (fetch, poll, mutations) is `use-notification-feed.ts` beside this file.
 */

export type NotificationTone = "neutral" | "accent" | Exclude<StatusTone, "info">;

/** What the panel needs from a row, whatever product wrote it. */
export type NotificationLike = {
  id: string;
  createdAt: string;
  readAt: string | null;
  /** A product grouping a tab can match on (Pulse: "needs-you" / "happening"). */
  section?: string;
};

/** A tab over the feed. All and Unread are always there; a product adds its own. */
export type NotificationView<T extends NotificationLike = NotificationLike> = {
  id: string;
  label: string;
  match: (item: T) => boolean;
};

export const ALL_VIEW: NotificationView = { id: "all", label: NOTIFICATIONS_MESSAGES.all, match: () => true };
export const UNREAD_VIEW: NotificationView = { id: "unread", label: NOTIFICATIONS_MESSAGES.unread, match: (n) => !n.readAt };

/** A day heading's identity. Its English spelling stays the value, as before;
 * the panel draws the heading from `messages.notifications.days[bucket]`. */
export type DayBucket = "Today" | "Yesterday" | "This week" | "Earlier";

const DAY_MS = 86_400_000;

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** A calendar day in an IANA zone, as whole days since the epoch, for counting days between two instants. */
function zonedDay(ms: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat(DIGITS_LOCALE, { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(ms);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Math.round(Date.UTC(part("year"), part("month") - 1, part("day")) / DAY_MS);
}

/** The heading a row sits under, by the reader's own calendar day, or by the
 * calendar in `timeZone` when one is given (LocaleProvider's zone). */
export function dayBucket(createdAt: string, now: number = Date.now(), timeZone?: string): DayBucket {
  const at = new Date(createdAt).getTime();
  if (timeZone) {
    const days = zonedDay(now, timeZone) - zonedDay(at, timeZone);
    return days <= 0 ? "Today" : days === 1 ? "Yesterday" : days <= 6 ? "This week" : "Earlier";
  }
  const today = startOfDay(now);
  if (at >= today) return "Today";
  if (at >= today - DAY_MS) return "Yesterday";
  if (at >= today - 6 * DAY_MS) return "This week";
  return "Earlier";
}

/**
 * Rows grouped under their day headings, newest first, headings in calendar
 * order. A heading with no rows is left out rather than drawn empty.
 */
export function groupByDay<T extends NotificationLike>(items: readonly T[], now: number = Date.now(), timeZone?: string): Array<{ day: DayBucket; items: T[] }> {
  const order: DayBucket[] = ["Today", "Yesterday", "This week", "Earlier"];
  const groups = new Map<DayBucket, T[]>(order.map((d) => [d, []]));
  const sorted = [...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  for (const item of sorted) groups.get(dayBucket(item.createdAt, now, timeZone))!.push(item);
  return order.filter((d) => groups.get(d)!.length > 0).map((day) => ({ day, items: groups.get(day)! }));
}

/**
 * The time a row prints, in the register of its heading: under Today a
 * relative "12m ago", under Yesterday the clock, under This week the weekday
 * and clock, and under Earlier the date. "Yesterday" over "yesterday" said
 * the same thing twice; a heading plus the clock says when. Without a
 * `timeZone` the clock and the calendar are the reader's own.
 */
export function rowTime(
  createdAt: string,
  now: number = Date.now(),
  locale = HOUSE_LOCALE,
  { timeZone, words = NOTIFICATIONS_MESSAGES }: { timeZone?: string; words?: Pick<NotificationsMessages, "justNow" | "minutesAgo" | "hoursAgo"> } = {},
): string {
  const at = new Date(createdAt);
  const bucket = dayBucket(createdAt, now, timeZone);
  if (bucket === "Today") {
    const minutes = Math.max(0, Math.round((now - at.getTime()) / 60_000));
    if (minutes < 1) return words.justNow;
    if (minutes < 60) return words.minutesAgo(minutes);
    return words.hoursAgo(Math.floor(minutes / 60));
  }
  const zone = timeZone ? { timeZone } : {};
  const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", ...zone }).format(at);
  if (bucket === "Yesterday") return clock;
  if (bucket === "This week") return `${new Intl.DateTimeFormat(locale, { weekday: "short", ...zone }).format(at)} ${clock}`;
  const year = (ms: number) => timeZone ? Number(new Intl.DateTimeFormat(DIGITS_LOCALE, { year: "numeric", timeZone }).format(ms)) : new Date(ms).getFullYear();
  const sameYear = year(at.getTime()) === year(now);
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", ...zone, ...(sameYear ? {} : { year: "numeric" }) }).format(at);
}

export function unreadOf<T extends NotificationLike>(items: readonly T[]): T[] {
  return items.filter((n) => !n.readAt);
}

/**
 * What makes a row "this one, as of now": its id plus its createdAt. Cape and
 * Fennec fold a repeat (a second voicemail, a document opened again) into the
 * existing unread row, keeping the id and moving createdAt forward, so the id
 * alone cannot tell a repeat from what was already there. A row with no
 * createdAt falls back to its id.
 */
export function arrivalKey(row: Pick<NotificationLike, "id" | "createdAt">): string {
  return row.createdAt ? `${row.id}@${row.createdAt}` : row.id;
}

/** The keys a look saw: what `arrivedRows` is handed as `seen` on the next one. */
export function arrivalKeys(rows: readonly Pick<NotificationLike, "id" | "createdAt">[]): Set<string> {
  return new Set(rows.map(arrivalKey));
}

/**
 * The rows that are news since the last look: unread, and not among the
 * `arrivalKeys` that look saw, so a row whose createdAt moved (a repeat
 * folded into it) has arrived again, while marking one read (readAt changes,
 * createdAt does not) announces nothing. The first look (`seen` undefined) has
 * no news, so a page load never notifies about what was already there. The
 * bell runs every supplied feed's rows through this for its desktop notices,
 * as the polled feed's loader does.
 */
export function arrivedRows<T extends NotificationLike>(seen: ReadonlySet<string> | undefined, rows: readonly T[]): T[] {
  if (!seen) return [];
  return rows.filter((row) => !row.readAt && !seen.has(arrivalKey(row)));
}

/** What the bell's badge prints: nothing at zero, a number to nine, then 9+. */
export function badgeText(count: number): string | null {
  if (count <= 0) return null;
  return count > 9 ? "9+" : String(count);
}

/** The bell's accessible name, which carries the count the badge only draws. */
export function bellLabel(count: number, words: Pick<NotificationsMessages, "bell"> = NOTIFICATIONS_MESSAGES): string {
  return words.bell(count);
}
