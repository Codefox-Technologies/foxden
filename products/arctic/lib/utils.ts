import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { clockTime, dayLabel, formatRelativeTime, shortDate } from "@codefox/shared/format";
import { slugify } from "@codefox/shared/format/slug.ts";
import { PLAYGROUND_WORKSPACE_LABEL } from "./playground-copy";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatClock(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/**
 * Elapsed offset for a transcript line. Unlike `formatClock` this rolls over
 * into hours — a 90-minute call rendered "90:00", which reads as a wall clock
 * and is wrong past the first hour.
 */
export function formatTimecode(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** "Today · 14:05" / "Yesterday · 09:30" / "Tomorrow · 10:00", then a short date. */
export function relativeDate(iso: string): string {
  const day = dayLabel(iso);
  return ["Today", "Yesterday", "Tomorrow"].includes(day) ? `${day} · ${clockTime(iso)}` : shortDate(iso);
}

/**
 * Kebab-case a title for use in filenames or URL slugs. Strips everything that
 * isn't ASCII alphanumeric to a hyphen, collapses runs, trims edges, caps at
 * 60 chars, and defaults to "meeting" when the input has nothing usable.
 */
export function slugifyTitle(s: string): string {
  return slugify(s, { maxLength: 60, fallback: "meeting" });
}

/**
 * URL slug for a meeting — `<kebab-title>-<12char-id-suffix>`. The 12 chars are
 * the part of `meeting.id` after the `m_` prefix (see app/api/bots/route.ts:12
 * for the id format), which is what makes the slug uniquely resolvable back to
 * an id without a database lookup. Examples:
 *   { id: "m_abc123def456", title: "Weekly sync" } → "weekly-sync-abc123def456"
 *   { id: "m_abc123def456", title: "" }            → "meeting-abc123def456"
 */
export function slugForMeeting(m: { id: string; title: string }): string {
  const suffix = m.id.replace(/^m_/, "");
  return `${slugifyTitle(m.title)}-${suffix}`;
}

/**
 * Pull the meeting id back out of a URL slug produced by `slugForMeeting`.
 * Returns null when the slug doesn't look right — the route should treat that
 * as a 404 (or a fall-through to the legacy `?meeting=` behavior).
 * Rule: everything after the LAST hyphen is the 12-char suffix; the id format
 * `m_<12 chars>` is fixed (see app/api/bots/route.ts), so anything else is
 * either a truncated share or a bogus URL.
 */
export function idFromSlug(slug: string): string | null {
  const idx = slug.lastIndexOf("-");
  if (idx < 0 || idx === slug.length - 1) return null;
  const suffix = slug.slice(idx + 1);
  if (!/^[a-z0-9]{12}$/i.test(suffix)) return null;
  return `m_${suffix}`;
}

/**
 * Relative-future label for "upcoming" Sidebar rows — "in 5m", "in 3h",
 * "tomorrow", "in 2d": the suite's narrow ladder, read forward. A start time
 * that's already passed (the dispatch sweep hasn't caught up yet) reads as
 * "due" — the same word `dispatchTiming` (lib/auto-join.ts) uses for that
 * window.
 */
export function relFuture(iso: string): string {
  return Date.parse(iso) <= Date.now() ? "due" : formatRelativeTime(iso, { style: "narrow" });
}

/**
 * The calendar's week heading: "Sep 20 – 26, 2026", "Sep 27 – Oct 3, 2026",
 * "Dec 27, 2026 – Jan 2, 2027". `formatRange` drops whatever the two ends
 * share. Formatting each end separately asked ICU for a day and a year with no
 * month, which it renders as "2026 (day: 26)".
 */
export function weekRangeLabel(start: Date, end: Date, locale?: string): string {
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", year: "numeric" }).formatRange(start, end);
}

/**
 * What to call the organization in "Everyone at …" copy.
 *
 * The org's stored name (`useBrand().orgName`, from the organizations row)
 * wins. The email-domain transform is only a fallback: with
 * `EXPLICIT_ORG_DOMAINS` the viewer's domain need not be the org's, and a
 * codefox.ai admin inside a client's org would otherwise read "Everyone at
 * Codefox". Empty string when nothing is known — the callers then say "your
 * organization" rather than printing a blank.
 *
 * Lives here rather than in a page because two surfaces word the same sentence
 * now: the workspace's access copy and Settings → Calendar's sharing rule.
 */
export function orgLabelFrom(
  email?: string | null,
  orgId?: string | null,
  orgName?: string | null,
  playground = false,
): string {
  // A playground workspace is one person's own, whatever its stored name ("Guest's workspace").
  if (playground) return PLAYGROUND_WORKSPACE_LABEL;
  if (orgName?.trim()) return orgName.trim();
  const domain = email?.split("@")[1] ?? "";
  const base = domain
    ? domain.split(".")[0]
    : (orgId ?? "").replace(/^org_/, "").split("_")[0];
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : "";
}

/**
 * Lightweight email sanity check — mirrors the server's `validateEmail`
 * (lib/email.ts) without importing a server module into client bundles. One
 * copy, used by every client surface that accepts an address (the email-notes
 * modal, the share-with picker), so "what counts as an email" cannot drift
 * between the two ways of typing one.
 */
export function isEmailish(s: string): boolean {
  if (!s) return false;
  const t = s.trim();
  if (t.length === 0 || t.length > 254 || /\s/.test(t)) return false;
  const at = t.indexOf("@");
  if (at <= 0 || at === t.length - 1) return false;
  if (t.indexOf("@", at + 1) !== -1) return false;
  return t.slice(at + 1).includes(".");
}
