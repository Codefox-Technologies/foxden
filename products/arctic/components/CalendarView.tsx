"use client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Ban, ChevronLeft, ChevronRight, Lock, CalendarClock } from "lucide-react";
import type {
  AutoJoinOverride,
  AutoJoinRule,
  CalendarProvider,
  Meeting,
} from "@/lib/types";
import {
  CALENDAR_PROVIDERS,
  CALENDAR_PROVIDER_META,
  isActive,
  visibilityOf,
} from "@/lib/types";
import { badgeForViewer, BADGE_NOTE, type JoinBadge } from "@/lib/auto-join";
import type { CalendarEvent } from "@/lib/calendar";
import { buildDayMap, type CalendarViewItem } from "@/lib/calendar-merge";
import { Button, IconButton, buttonClass } from "@brand/react/controls";
import { EmptyState, PageHeader } from "@brand/react/feedback";
import { Figure, FiguresBand } from "@brand/react/Figures";
import { HeadBand, ScopeLine } from "@brand/react/Frame";
import { calendarFigures, calendarSentence, isSelfDeclined } from "@/lib/calendar-figures";
import { formatRelativeTime } from "@codefox/shared/format";
import { Segmented } from "@brand/react/Filter";
import { EventDetailsPopover } from "./EventDetailsPopover";
import { SyncButton } from "./SyncButton";
import { cn, weekRangeLabel } from "@/lib/utils";
import { useBrand } from "@/components/Providers";
import { withBasePath } from "@codefox/shared/http/base-path";

type Mode = "month" | "week";

interface Props {
  meetings: Meeting[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** Google Calendar events for the visible window (read-through). */
  calendarEvents?: CalendarEvent[];
  /** True when the current user has a live Google Calendar connection. */
  calendarConnected?: boolean;
  /** True when the app has Google OAuth env vars — controls whether we surface
   *  the Connect CTA at all (silent when unconfigured). */
  oauthConfigured?: boolean;
  /** Which calendar providers this deployment can offer, from the status
   *  payload (`GET /api/calendar`). Undefined while that fetch is still in
   *  flight — the CTA falls back to the one provider it has always offered
   *  rather than rendering with no button. */
  providers?: Record<CalendarProvider, boolean>;
  /** Dispatch a bot for a calendar event from the popover. Optional so the view
   *  degrades to view-only when the parent hasn't wired it. */
  onSendBot?: (event: CalendarEvent) => Promise<void> | void;
  /** Emitted on cursor/mode change with the visible ISO range so the parent hook
   *  can refetch. Range math mirrors `hooks/useCalendarEvents.ts` exactly. */
  onWindowChange?: (fromISO: string, toISO: string) => void;
  /** Controlled cursor date. When provided, the parent owns navigation state
   *  and the view mirrors it (`app/page.tsx` lifts this so `useCalendarEvents`
   *  can key on it). Undefined → the view keeps its own local cursor. */
  cursor?: Date;
  /** Controlled view mode ("month" | "week"). Same lifting story as `cursor`. */
  mode?: Mode;
  /** Fired when the user navigates while in controlled-cursor mode. No-op if
   *  the parent doesn't pass `cursor` — internal state handles it instead. */
  onCursorChange?: (cursor: Date) => void;
  /** Fired when the user toggles month/week while in controlled-mode. */
  onModeChange?: (mode: Mode) => void;
  /**
   * Fired when an attendee avatar inside the event-details popover is clicked.
   * Anchor is the clicked element so the parent can position a follow-up
   * PersonPopover against it.
   */
  onOpenPerson?: (email: string, anchor: HTMLElement) => void;
  /**
   * The viewer's own connection-level auto-join rule. `null`/undefined = not
   * yet known — join badges stay hidden instead of guessing (a rule-"none"
   * user must never flash a "Will join" badge).
   */
  viewerRule?: AutoJoinRule | null;
  /** Session user id — gates the popover's record switch to the meeting owner. */
  currentUserId?: string;
  /** Server-side last-synced timestamp for the header SyncButton subtext. */
  lastSyncedAt?: string | null;
  /** Fired after a successful header sync so the parent reloads meetings + events. */
  onSynced?: () => void;
  /**
   * Persist a per-meeting auto-join override from the popover switch (`null`
   * clears it — follow the rule again). Must reject on failure so the popover
   * can show its error line.
   */
  onToggleAutoJoin?: (m: Meeting, next: AutoJoinOverride | null) => Promise<void>;
  /** App-level filters are narrowing `meetings`: an empty period is a filter
   *  that matched nothing, so its fox searches instead of sleeping. */
  filtered?: boolean;
  /** The meetings have not arrived yet: the head draws no sentence and no
   *  figures until they have, rather than counting an empty list as zero. */
  loading?: boolean;
}

/**
 * What the details popover is showing: an event chip (`event` only), or a
 * meeting chip carrying its paired source event when the window has it.
 */
interface OpenItem {
  meeting?: Meeting;
  event?: CalendarEvent;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const HOUR_H = 48; // px per hour in week view
const MAX_WEEK_COLS = 3; // cap visible lanes in a cluster so a single block stays readable

/** Tinted block style for a meeting on the grid (reuses the brand tokens). */
// Text rides --accent-ink (the accent itself is under the 4.5:1 text gate on
// light tints); the tint alphas are the exact values the selected-indicator
// contract test composites against: change them only in lock-step with it.
const MEETING_BLOCK = "bg-accent/10 text-accent-ink border-accent/25 hover:bg-accent/15";

function startOfDay(d: Date) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}
function addDays(d: Date, n: number) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}
function startOfWeek(d: Date) {
  const x = startOfDay(d);
  x.setDate(x.getDate() - x.getDay()); // week starts Sunday
  return x;
}
/** End-of-week helper mirrors `hooks/useCalendarEvents.ts` — same convention
 *  (Sunday-start, clamped to 23:59:59.999) so onWindowChange emits a range the
 *  hook considers stable. */
function endOfWeek(d: Date) {
  const s = startOfWeek(d);
  return new Date(s.getTime() + 7 * 86_400_000 - 1);
}
function sameDay(a: Date, b: Date) {
  return a.toDateString() === b.toDateString();
}
function sameMonth(a: Date, b: Date) {
  return a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear();
}

/** Compute the visible ISO window the way `useCalendarEvents` does (Sunday-start,
 *  ±1 day pad on both edges). Kept co-located so a drift here is easy to spot. */
function visibleWindow(cursor: Date, mode: Mode): { fromISO: string; toISO: string } {
  if (mode === "month") {
    const monthStart = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    const monthEnd = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0);
    const gridStart = startOfWeek(monthStart);
    const gridEnd = endOfWeek(monthEnd);
    return {
      fromISO: addDays(gridStart, -1).toISOString(),
      toISO: addDays(gridEnd, 1).toISOString(),
    };
  }
  const weekStart = startOfWeek(cursor);
  return {
    fromISO: addDays(weekStart, -1).toISOString(),
    toISO: addDays(weekStart, 8).toISOString(), // +7 days of week + 1 day pad
  };
}

// `CalendarViewItem` is re-exported from `lib/calendar-merge` so consumers that
// used to import it from this file keep working.
export type { CalendarViewItem } from "@/lib/calendar-merge";

export function CalendarView({
  meetings,
  selectedId,
  onSelect,
  calendarEvents = [],
  calendarConnected = false,
  oauthConfigured = false,
  providers,
  onSendBot,
  onWindowChange,
  cursor: cursorProp,
  mode: modeProp,
  onCursorChange,
  onModeChange,
  onOpenPerson,
  viewerRule = null,
  currentUserId,
  lastSyncedAt,
  onSynced,
  onToggleAutoJoin,
  filtered = false,
  loading = false,
}: Props) {
  const today = useMemo(() => startOfDay(new Date()), []);
  // Optional controlled cursor/mode: when the parent passes either, we defer
  // to it; otherwise we keep local state so uncontrolled callers still work.
  const [internalMode, setInternalMode] = useState<Mode>("month");
  const [internalCursor, setInternalCursor] = useState<Date>(() => startOfDay(new Date()));
  const mode = modeProp ?? internalMode;
  const cursor = cursorProp ?? internalCursor;
  const setMode = useCallback(
    (next: Mode) => {
      if (modeProp === undefined) setInternalMode(next);
      onModeChange?.(next);
    },
    [modeProp, onModeChange],
  );
  const setCursor = useCallback(
    (updater: Date | ((prev: Date) => Date)) => {
      const next = typeof updater === "function" ? (updater as (p: Date) => Date)(cursor) : updater;
      if (cursorProp === undefined) setInternalCursor(next);
      onCursorChange?.(next);
    },
    [cursor, cursorProp, onCursorChange],
  );

  // Popover state lives at the view level so switching mode/cursor can close it
  // (chip anchors unmount on either change, leaving a dangling ref otherwise).
  const [openItem, setOpenItem] = useState<OpenItem | null>(null);
  const anchorRef = useRef<HTMLElement | null>(null);
  const handleOpenEvent = (event: CalendarEvent, anchor: HTMLElement) => {
    anchorRef.current = anchor;
    setOpenItem({ event });
  };
  // Meeting chips with a join badge (upcoming/cancelled imports) open the
  // popover too — that is where the record switch lives; dispatched/live/done
  // meetings keep their old click-through to the meeting view.
  const handleOpenMeeting = (
    meeting: Meeting,
    event: CalendarEvent | undefined,
    anchor: HTMLElement,
  ) => {
    anchorRef.current = anchor;
    setOpenItem({ meeting, event });
  };
  const handleCloseEvent = () => setOpenItem(null);

  // The popover's meeting must track live state (optimistic override merges
  // land in the `meetings` prop) — the snapshot captured at click time would
  // freeze the switch. Look the row back up by id on every render.
  const openMeeting = openItem?.meeting
    ? meetings.find((m) => m.id === openItem.meeting!.id) ?? openItem.meeting
    : undefined;

  // Meetings and events bucketed by calendar day. Events whose
  // `${id}:${start}` matches any Meeting.calendarEventId are hidden — the
  // pure helper lives in `lib/calendar-merge.ts` (see tests there).
  const byDayCombined = useMemo(
    () => buildDayMap(meetings, calendarEvents),
    [meetings, calendarEvents],
  );

  // Close any open popover when the anchor unmounts under a mode/cursor change.
  useEffect(() => {
    setOpenItem(null);
    anchorRef.current = null;
  }, [mode, cursor]);

  // Emit visible-window changes to the parent — held in a ref so an unstable
  // `onWindowChange` identity doesn't re-fire the effect on every render.
  const onWindowChangeRef = useRef(onWindowChange);
  useEffect(() => {
    onWindowChangeRef.current = onWindowChange;
  }, [onWindowChange]);
  useEffect(() => {
    if (!onWindowChangeRef.current) return;
    const { fromISO, toISO } = visibleWindow(cursor, mode);
    onWindowChangeRef.current(fromISO, toISO);
  }, [cursor, mode]);

  const step = (dir: number) => {
    setCursor((c) => {
      if (mode === "week") return addDays(c, dir * 7);
      return new Date(c.getFullYear(), c.getMonth() + dir, 1);
    });
  };
  const goToday = () => setCursor(startOfDay(new Date()));
  const openDay = (d: Date) => {
    setCursor(startOfDay(d));
    setMode("week");
  };

  const title =
    mode === "month"
      ? cursor.toLocaleDateString(undefined, { month: "long", year: "numeric" })
      : weekRangeLabel(startOfWeek(cursor), addDays(startOfWeek(cursor), 6));

  // The period the grid draws: the month itself (not the spill-over days
  // around it), or the week.
  const period =
    mode === "month"
      ? { from: new Date(cursor.getFullYear(), cursor.getMonth(), 1), to: new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1) }
      : { from: startOfWeek(cursor), to: addDays(startOfWeek(cursor), 7) };
  // "this month" only while the period holds today; otherwise it names itself.
  const now = new Date();
  const current = now >= period.from && now < period.to;
  const span = current
    ? mode === "month" ? "this month" : "this week"
    : mode === "month" ? `in ${cursor.toLocaleDateString(undefined, { month: "long" })}` : "that week";
  const figures = calendarFigures(byDayCombined, period, now, viewerRule);

  // When Google OAuth is configured but the user hasn't connected, replace the
  // grid with a full-panel CTA. When OAuth is unconfigured, stay silent — we
  // don't want to nag admins about a feature they haven't enabled.
  const showConnectCTA = !calendarConnected && oauthConfigured;

  return (
    <main className="flex min-w-0 flex-1 flex-col [@media(max-width:1023px)_and_(max-height:600px)]:min-h-[calc(100dvh-3rem)] [@media(max-width:1023px)_and_(max-height:600px)]:shrink-0">
      {/* The canon's collection frame (4.1, 4.4, 4.5): the head band holds the
          title, the one sentence, the scope line and the strip of figures, all
          counted off the items the grid below draws for this period. */}
      <HeadBand composition="collection" className="shrink-0">
        <PageHeader
          title={title}
          description={showConnectCTA || loading ? undefined : calendarSentence(figures, span)}
          actions={
            <>
              <div className="flex items-center gap-1">
                <IconButton onClick={() => step(-1)} title="Previous" aria-label="Previous">
                  <ChevronLeft className="h-[18px] w-[18px]" />
                </IconButton>
                <Button size="sm" onClick={goToday}>
                  Today
                </Button>
                <IconButton onClick={() => step(1)} title="Next" aria-label="Next">
                  <ChevronRight className="h-[18px] w-[18px]" />
                </IconButton>
              </div>
              <Segmented
                label="Calendar view"
                size="sm"
                options={[
                  { value: "month", label: "Month" },
                  { value: "week", label: "Week" },
                ]}
                value={mode}
                onValueChange={(next) => setMode(next as Mode)}
              />
              {calendarConnected && (
                <SyncButton
                  variant="labeled"
                  lastSyncedAt={lastSyncedAt}
                  onSynced={onSynced}
                />
              )}
            </>
          }
        />
        {!showConnectCTA && (
          <>
            {/* What is counted, then how fresh: the calendar's last sync when one
                is connected; the meetings themselves arrive as they change. */}
            <ScopeLine scope={filtered ? "Meetings matching your filters" : calendarConnected ? "Your calendar and every meeting you can see" : "Every meeting you can see"}>
              {calendarConnected && lastSyncedAt ? `, calendar synced ${formatRelativeTime(lastSyncedAt)}` : ", updated as meetings change"}
            </ScopeLine>
            {!loading && <FiguresBand label={`Meetings ${span}`}>
              <Figure
                name="Notetaker joins"
                value={figures.joining}
                unit={`of ${figures.upcoming} upcoming`}
              />
              <Figure name="Meetings" value={figures.total} unit={span} />
              <Figure name="Recorded" value={figures.recorded} unit="so far" />
              <Figure
                name="Not recorded"
                value={figures.missed}
                unit={figures.missed === 1 ? "meeting" : "meetings"}
                tone={figures.missed > 0 ? "past" : "plain"}
              />
            </FiguresBand>}
          </>
        )}
      </HeadBand>

      {showConnectCTA ? (
        <ConnectCTA providers={providers} />
      ) : (
        <>
          <div className="hidden min-h-0 flex-1 lg:flex">
            {mode === "month" ? (
              <MonthGrid
                cursor={cursor}
                today={today}
                byDay={byDayCombined}
                selectedId={selectedId}
                viewerRule={viewerRule}
                onSelect={onSelect}
                onOpenDay={openDay}
                onOpenEvent={handleOpenEvent}
                onOpenMeeting={handleOpenMeeting}
              />
            ) : (
              <WeekGrid
                cursor={cursor}
                today={today}
                byDay={byDayCombined}
                selectedId={selectedId}
                viewerRule={viewerRule}
                onSelect={onSelect}
                onOpenEvent={handleOpenEvent}
                onOpenMeeting={handleOpenMeeting}
              />
            )}
          </div>
          <MobileAgenda
            cursor={cursor}
            mode={mode}
            byDay={byDayCombined}
            selectedId={selectedId}
            viewerRule={viewerRule}
            onSelect={onSelect}
            onOpenEvent={handleOpenEvent}
            onOpenMeeting={handleOpenMeeting}
            filtered={filtered}
          />
        </>
      )}

      <EventDetailsPopover
        event={openItem?.event ?? null}
        meeting={openMeeting}
        viewerRule={viewerRule}
        isOwner={
          !!currentUserId &&
          !!openMeeting?.createdBy &&
          openMeeting.createdBy === currentUserId
        }
        onToggleAutoJoin={onToggleAutoJoin}
        anchorRef={anchorRef}
        open={openItem !== null}
        onClose={handleCloseEvent}
        onSendBot={onSendBot}
        onOpenPerson={onOpenPerson}
      />
    </main>
  );
}

/* -------------------------------------------------------------- mobile agenda */

/**
 * Seven dense calendar columns are not a phone interface. On narrow screens,
 * preserve the same month/week window and event actions as a dated agenda;
 * the spatial grids remain unchanged from `lg` upward.
 */
function MobileAgenda({
  cursor,
  mode,
  byDay,
  selectedId,
  viewerRule,
  onSelect,
  onOpenEvent,
  onOpenMeeting,
  filtered,
}: {
  cursor: Date;
  mode: Mode;
  byDay: Map<string, CalendarViewItem[]>;
  selectedId: string | null;
  viewerRule: AutoJoinRule | null;
  onSelect: (id: string) => void;
  onOpenEvent: (event: CalendarEvent, anchor: HTMLElement) => void;
  onOpenMeeting: (m: Meeting, event: CalendarEvent | undefined, anchor: HTMLElement) => void;
  filtered: boolean;
}) {
  const first =
    mode === "month"
      ? new Date(cursor.getFullYear(), cursor.getMonth(), 1)
      : startOfWeek(cursor);
  const count =
    mode === "month"
      ? new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0).getDate()
      : 7;
  const sections = Array.from({ length: count }, (_, index) => {
    const day = addDays(first, index);
    return { day, items: byDay.get(day.toDateString()) ?? [] };
  }).filter(({ items }) => items.length > 0);

  if (sections.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-6 lg:hidden">
        <EmptyState bare filtered={filtered} title="Nothing scheduled" hint={`No meetings or calendar events in this ${mode}.`} />
      </div>
    );
  }

  return (
    <div
      role="region"
      aria-label={`${mode === "month" ? "Monthly" : "Weekly"} calendar agenda`}
      className="min-h-0 flex-1 overflow-y-auto px-(--fx-page-px) py-3 lg:hidden"
    >
      <div className="space-y-5 pb-5">
        {sections.map(({ day, items }) => {
          const headingId = `agenda-${day.getTime()}`;
          return (
            <section key={day.toISOString()} aria-labelledby={headingId}>
              <h2
                id={headingId}
                className="sticky top-0 z-10 border-b border-border bg-background/95 pb-1.5 pt-1 font-mono text-xs uppercase tracking-widest text-muted backdrop-blur-sm"
              >
                {day.toLocaleDateString(undefined, {
                  weekday: "short",
                  month: "short",
                  day: "numeric",
                })}
              </h2>
              <div className="mt-2 space-y-1.5">
                {items.map((item) =>
                  item.kind === "meeting" ? (
                    <MobileMeetingRow
                      key={`m:${item.meeting.id}`}
                      meeting={item.meeting}
                      event={item.event}
                      selected={item.meeting.id === selectedId}
                      badge={badgeForViewer(item.meeting, viewerRule)}
                      onSelect={onSelect}
                      onOpen={onOpenMeeting}
                    />
                  ) : (
                    <MobileEventRow
                      key={`e:${item.event.id}:${item.event.start}`}
                      event={item.event}
                      onOpen={onOpenEvent}
                    />
                  ),
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

function MobileMeetingRow({
  meeting,
  event,
  selected,
  badge,
  onSelect,
  onOpen,
}: {
  meeting: Meeting;
  event?: CalendarEvent;
  selected: boolean;
  badge: JoinBadge;
  onSelect: (id: string) => void;
  onOpen: (meeting: Meeting, event: CalendarEvent | undefined, anchor: HTMLElement) => void;
}) {
  const note = badge ? BADGE_NOTE[badge] : null;
  const cancelled = badge === "cancelled";
  const time = new Date(meeting.startedAt).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  return (
    <button
      type="button"
      aria-haspopup={badge !== null ? "dialog" : undefined}
      onClick={(click) =>
        badge !== null ? onOpen(meeting, event, click.currentTarget) : onSelect(meeting.id)
      }
      className={cn(
        "fx-press cursor-pointer relative flex w-full items-center gap-3 overflow-hidden rounded-lg border border-border bg-surface px-3 py-2.5 text-left outline-none hover:border-border-strong hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-focus-ring",
        selected &&
          "before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-selected before:content-['']",
      )}
    >
      <span className="w-14 shrink-0 font-mono text-xs text-muted-foreground">{time}</span>
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "block truncate text-sm font-medium text-foreground",
            cancelled && "text-muted line-through",
          )}
        >
          {meeting.title}
        </span>
        <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted">
          {visibilityOf(meeting) === "private" && (
            <Lock className="h-3 w-3" aria-label="Private" />
          )}
        </span>
      </span>
      {badge === "will_join" && (
        <CalendarClock className="h-4 w-4 shrink-0 text-accent-ink" aria-hidden="true" />
      )}
      {badge === "wont_join" && (
        <Ban className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      )}
      {note && <span className="sr-only">{note}</span>}
    </button>
  );
}

function MobileEventRow({
  event,
  onOpen,
}: {
  event: CalendarEvent;
  onOpen: (event: CalendarEvent, anchor: HTMLElement) => void;
}) {
  const time = event.isAllDay
    ? "All day"
    : new Date(event.start).toLocaleTimeString(undefined, {
        hour: "numeric",
        minute: "2-digit",
      });
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      onClick={(click) => onOpen(event, click.currentTarget)}
      className="fx-press cursor-pointer flex w-full items-center gap-3 rounded-lg border border-dashed border-border bg-surface-2 px-3 py-2.5 text-left outline-none hover:border-border-strong focus-visible:ring-2 focus-visible:ring-focus-ring"
    >
      <span className="w-14 shrink-0 font-mono text-xs text-muted-foreground">{time}</span>
      <span
        className={cn(
          "min-w-0 flex-1 truncate text-sm font-medium text-foreground",
          isSelfDeclined(event) && "text-muted line-through",
        )}
      >
        {event.title}
      </span>
      <CalendarClock className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </button>
  );
}

/* ----------------------------------------------------------------- header bits */

/* --------------------------------------------------------------- connect state */

/**
 * Full-panel Connect CTA — mirrors the `Welcome` empty state on `app/page.tsx`
 * so a user landing on the calendar without a connection sees the same visual
 * cadence they'd see on the meetings side.
 */
function ConnectCTA({ providers }: { providers?: Record<CalendarProvider, boolean> }) {
  const brand = useBrand();
  // One button per configured provider, Google first, the first one primary —
  // on a Google-only install that is exactly the single primary button this
  // screen has always shown. An absent `providers` (status fetch still in
  // flight, or a payload from an image that predates it) reads as Google-only
  // for the same reason the connect route defaults there.
  const offered = CALENDAR_PROVIDERS.filter((p) => providers?.[p] ?? p === "google");
  // With neither OAuth pair set there is no button to draw, and "Connect your
  // calendar" over an empty row is the worst reading of that: the user retries,
  // then reports the product as broken. Name the missing setting instead — the
  // operator is the only person who can act on it.
  const unconfigured = offered.length === 0;
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
      <CalendarClock className="mb-4 h-14 w-14 text-muted-foreground" />
      {/* Display moment — Sora 600 (H1 30/1.20); Instrument Serif is sunset. */}
      <h2 className="font-display text-3xl font-semibold leading-tight tracking-tight text-foreground text-balance">
        {unconfigured ? "Calendar isn’t set up yet" : "Connect your calendar"}
      </h2>
      <p className="mt-2 max-w-[420px] text-sm text-muted-foreground">
        {unconfigured
          ? `This deployment has no calendar provider configured, so there is nothing for ${brand.name} to connect to. Ask your operator to set the Google or Microsoft OAuth client.`
          : `${brand.name} imports your meetings so you can plan the week and send a notetaker in one click.`}
      </p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
        {/* The anchor wears the button classes rather than wrapping a <Button>:
            one interactive element, one tab stop, one thing for a screen reader
            to announce. Same pattern as MeetingView's banner links. */}
        {offered.map((p, i) => (
          <a
            key={p}
            href={withBasePath(`/api/calendar/connect?provider=${p}`)}
            className={buttonClass({ variant: i === 0 ? "primary" : "secondary", size: "touch" })}
          >
            Connect {CALENDAR_PROVIDER_META[p].label}
          </a>
        ))}
      </div>
      {!unconfigured && (
        <p className="mt-3 text-xs text-muted-foreground">
          We only read your primary calendar. Nothing is stored.
        </p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------- month view */

function MonthGrid({
  cursor,
  today,
  byDay,
  selectedId,
  viewerRule,
  onSelect,
  onOpenDay,
  onOpenEvent,
  onOpenMeeting,
}: {
  cursor: Date;
  today: Date;
  byDay: Map<string, CalendarViewItem[]>;
  selectedId: string | null;
  viewerRule: AutoJoinRule | null;
  onSelect: (id: string) => void;
  onOpenDay: (d: Date) => void;
  onOpenEvent: (event: CalendarEvent, anchor: HTMLElement) => void;
  onOpenMeeting: (m: Meeting, event: CalendarEvent | undefined, anchor: HTMLElement) => void;
}) {
  const monthStart = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const gridStart = startOfWeek(monthStart);
  const monthEnd = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0);
  const rows = Math.ceil((monthStart.getDay() + monthEnd.getDate()) / 7);
  const days = Array.from({ length: rows * 7 }, (_, i) => addDays(gridStart, i));

  return (
    <div className="flex min-h-0 flex-1 flex-col px-(--fx-page-px) py-4">
      <div className="grid grid-cols-7">
        {WEEKDAYS.map((w) => (
          <div
            key={w}
            className="pb-2 text-center text-xs font-medium text-muted"
          >
            {w}
          </div>
        ))}
      </div>
      <div
        className="grid min-h-0 flex-1 grid-cols-7 overflow-hidden rounded-lg border border-border"
        style={{ gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}
      >
        {days.map((day, i) => {
          const list = byDay.get(day.toDateString()) ?? [];
          const inMonth = sameMonth(day, cursor);
          const isToday = sameDay(day, today);
          const shown = list.slice(0, 3);
          const extra = list.length - shown.length;
          return (
            <div
              key={i}
              className={cn(
                "flex min-h-0 flex-col gap-0.5 border-b border-r border-border p-1.5 last:border-r-0",
                i % 7 === 6 && "border-r-0",
                i >= (rows - 1) * 7 && "border-b-0",
                !inMonth && "bg-surface-2/40"
              )}
            >
              <button
                onClick={() => onOpenDay(day)}
                className="fx-press mb-0.5 flex items-center self-start rounded-full outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                title="Open week"
              >
                <span
                  className={cn(
                    "flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-xs font-medium tabular-nums",
                    isToday
                      ? "bg-accent text-accent-foreground v9:bg-foreground v9:text-background"
                      : inMonth
                        ? "text-foreground hover:bg-surface-2"
                        : "text-muted-foreground hover:bg-surface-2"
                  )}
                >
                  {day.getDate()}
                </span>
              </button>
              <div className="flex min-h-0 flex-col gap-0.5 overflow-hidden">
                {shown.map((item) =>
                  item.kind === "meeting" ? (
                    <MonthChip
                      key={`m:${item.meeting.id}`}
                      m={item.meeting}
                      pairedEvent={item.event}
                      badge={badgeForViewer(item.meeting, viewerRule)}
                      selected={item.meeting.id === selectedId}
                      onSelect={() => onSelect(item.meeting.id)}
                      onOpenDetails={onOpenMeeting}
                    />
                  ) : (
                    <EventChip
                      key={`e:${item.event.id}:${item.event.start}`}
                      event={item.event}
                      onOpen={onOpenEvent}
                    />
                  )
                )}
                {extra > 0 && (
                  <button
                    onClick={() => onOpenDay(day)}
                    className="fx-press cursor-pointer rounded px-1 text-left text-xs font-medium tabular-nums text-muted-foreground outline-none hover:bg-surface-2 hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
                  >
                    +{extra} more
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function MonthChip({
  m,
  pairedEvent,
  badge,
  selected,
  onSelect,
  onOpenDetails,
}: {
  m: Meeting;
  /** Source calendar event paired by buildDayMap — handed to the popover. */
  pairedEvent?: CalendarEvent;
  badge: JoinBadge;
  selected: boolean;
  onSelect: () => void;
  onOpenDetails: (m: Meeting, event: CalendarEvent | undefined, anchor: HTMLElement) => void;
}) {
  // `isActive` excludes upcoming/cancelled by construction, so imported
  // meetings render CALM — the pulse stays reserved for genuinely live bots.
  const live = isActive(m.status);
  const cancelled = badge === "cancelled";
  const time = new Date(m.startedAt).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  const note = badge ? BADGE_NOTE[badge] : null;
  return (
    <button
      // Badge-bearing chips (upcoming/cancelled imports) open the details
      // popover — that's where the record switch lives; dispatched/live/done
      // meetings keep the click-through to the meeting workspace. The
      // aria-haspopup hint tells AT users which behavior this chip has.
      aria-haspopup={badge !== null ? "dialog" : undefined}
      onClick={(e) =>
        badge !== null ? onOpenDetails(m, pairedEvent, e.currentTarget) : onSelect()
      }
      title={note ? `${m.title} · ${time} · ${note}` : `${m.title} · ${time}`}
      className={cn(
        // `relative` + `overflow-hidden` exist for the selected bar below: they
        // position it and clip it to the chip's radius. Neither clips the focus
        // ring, which is the element's own box-shadow rather than a child.
        "fx-press cursor-pointer group relative flex w-full items-center gap-1 overflow-hidden rounded px-1.5 py-0.5 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
        // Selection is a bar, not a ring. A hairline ring in --accent at 40%
        // used to carry it, which failed twice over: composited over
        // --accent-soft that lands at 1.45:1, and it shares Tailwind's single
        // ring slot with the focus ring above, so focusing a selected chip
        // erased it and left only the --accent-soft fill — 1.13:1 on
        // --background, i.e. nothing at all. The bar owns its own box, so both
        // states can be seen at once. (Described rather than spelled: Tailwind
        // scans this file and a literal would re-generate the banned utility.)
        selected
          ? "bg-accent-soft before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-selected before:content-['']"
          : "hover:bg-surface-2"
      )}
    >
      {live ? (
        // Red is reserved for actual recording; any other live state (joining,
        // waiting, in call) pulses the quiet neutral — same convention as the
        // Sidebar dot and the MeetingView header. Red must mean "being
        // recorded", nothing weaker.
        <span
          className={cn(
            "h-1.5 w-1.5 shrink-0 animate-pulse rounded-full",
            m.status === "recording" ? "bg-recording" : "bg-foreground/70"
          )}
        />
      ) : (
        <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", "bg-accent")} />
      )}
      {visibilityOf(m) === "private" && (
        <Lock className="h-2.5 w-2.5 shrink-0 text-muted-foreground" />
      )}
      {/* Cancelled: recolor the title itself (muted + strike, mirrors Sidebar)
          rather than opacity-dimming the whole chip — a wrapper opacity would
          compound with the title's own alpha and fail 4.5:1 in light mode. */}
      <span
        className={cn(
          "truncate font-medium",
          cancelled ? "text-muted line-through" : "text-foreground/90"
        )}
      >
        {m.title}
      </span>
      {/* Join badge — non-text icon (12px). `text-accent-ink` (not raw
          text-accent): the chip switches to bg-accent-soft when selected, and
          the contract forbids raw accent on tinted fills (2.71:1 there). */}
      {badge === "will_join" && (
        <CalendarClock className="ml-auto h-3 w-3 shrink-0 text-accent-ink" aria-hidden="true" />
      )}
      {badge === "wont_join" && (
        <Ban className="ml-auto h-3 w-3 shrink-0 text-muted-foreground" aria-hidden="true" />
      )}
      {note && <span className="sr-only">{note}</span>}
    </button>
  );
}

/**
 * Calendar-only event chip (month view). Dashed border, no colored kind-dot,
 * leading `CalendarClock` so the affordance reads as "not-yet-a-meeting" at a
 * glance. `text-foreground` on `bg-surface-2` clears 4.5:1 in dark mode where
 * `text-muted-foreground` doesn't.
 */
function EventChip({
  event,
  onOpen,
}: {
  event: CalendarEvent;
  onOpen: (event: CalendarEvent, anchor: HTMLElement) => void;
}) {
  const declined = isSelfDeclined(event);
  const time = event.isAllDay
    ? "All day"
    : new Date(event.start).toLocaleTimeString(undefined, {
        hour: "numeric",
        minute: "2-digit",
      });
  return (
    <button
      aria-haspopup="dialog"
      onClick={(e) => onOpen(event, e.currentTarget)}
      title={`${event.title} · ${time}`}
      className="fx-press cursor-pointer group flex w-full items-center gap-1 rounded border border-dashed border-border bg-surface-2 px-1.5 py-0.5 text-left text-xs text-foreground outline-none hover:border-border-strong focus-visible:ring-2 focus-visible:ring-focus-ring"
    >
      <CalendarClock className="h-2.5 w-2.5 shrink-0 text-muted-foreground" />
      {/* Declined: recolor the title itself (muted + strike, mirrors the
          cancelled-chip treatment) rather than opacity-dimming the chip — a
          wrapper opacity compounds with the text color and lands ~3.1:1 on
          surface-2 in light mode. */}
      <span className={cn("truncate", declined && "text-muted line-through")}>
        {event.isAllDay ? `All day · ${event.title}` : event.title}
      </span>
    </button>
  );
}

/* -------------------------------------------------------------------- week view */

function WeekGrid({
  cursor,
  today,
  byDay,
  selectedId,
  viewerRule,
  onSelect,
  onOpenEvent,
  onOpenMeeting,
}: {
  cursor: Date;
  today: Date;
  byDay: Map<string, CalendarViewItem[]>;
  selectedId: string | null;
  viewerRule: AutoJoinRule | null;
  onSelect: (id: string) => void;
  onOpenEvent: (event: CalendarEvent, anchor: HTMLElement) => void;
  onOpenMeeting: (m: Meeting, event: CalendarEvent | undefined, anchor: HTMLElement) => void;
}) {
  const weekStart = startOfWeek(cursor);
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const scrollRef = useRef<HTMLDivElement>(null);

  // Open the grid scrolled to the working day (08:00), before paint to avoid a jump.
  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 8 * HOUR_H;
  }, []);

  // Live "now" line — tick once a minute so the indicator drifts down without
  // fighting the browser. Only shown when today falls within the visible week.
  const [nowMin, setNowMin] = useState<number>(() => minutesSinceMidnight(new Date()));
  useEffect(() => {
    const tick = () => setNowMin(minutesSinceMidnight(new Date()));
    tick();
    const id = setInterval(tick, 60_000);
    return () => clearInterval(id);
  }, []);
  const weekEnd = addDays(weekStart, 6);
  const todayInWeek = today >= weekStart && today <= weekEnd;

  return (
    <div className="flex min-h-0 flex-1 flex-col px-(--fx-page-px) py-4">
      {/* Day headers — aligned with the grid below via the hour-rail spacer. */}
      <div className="flex border-b border-border pb-2">
        <div className="w-9 shrink-0 sm:w-12" />
        {days.map((d, i) => {
          const isToday = sameDay(d, today);
          return (
            <div key={i} className="flex flex-1 flex-col items-center gap-0.5">
              <span className="text-xs font-medium text-muted">
                {WEEKDAYS[d.getDay()]}
              </span>
              <span
                className={cn(
                  "flex h-7 min-w-7 items-center justify-center rounded-full px-1.5 text-sm font-semibold tabular-nums",
                  isToday ? "bg-accent text-accent-foreground v9:bg-foreground v9:text-background" : "text-foreground"
                )}
              >
                {d.getDate()}
              </span>
            </div>
          );
        })}
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex" style={{ height: 24 * HOUR_H }}>
          {/* Hour rail */}
          <div className="w-9 shrink-0 sm:w-12">
            {Array.from({ length: 24 }, (_, h) => (
              <div key={h} className="relative" style={{ height: HOUR_H }}>
                {h > 0 && (
                  <span className="absolute -top-2 right-2 text-xs tabular-nums text-muted-foreground">
                    {formatHour(h)}
                  </span>
                )}
              </div>
            ))}
          </div>
          {/* Day columns */}
          {days.map((d, i) => {
            const isToday = sameDay(d, today);
            return (
              <DayColumn
                key={i}
                day={d}
                items={byDay.get(d.toDateString()) ?? []}
                isToday={isToday}
                nowMin={isToday && todayInWeek ? nowMin : null}
                selectedId={selectedId}
                viewerRule={viewerRule}
                onSelect={onSelect}
                onOpenEvent={onOpenEvent}
                onOpenMeeting={onOpenMeeting}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}

function DayColumn({
  day,
  items,
  isToday,
  nowMin,
  selectedId,
  viewerRule,
  onSelect,
  onOpenEvent,
  onOpenMeeting,
}: {
  day: Date;
  items: CalendarViewItem[];
  isToday: boolean;
  nowMin: number | null;
  selectedId: string | null;
  viewerRule: AutoJoinRule | null;
  onSelect: (id: string) => void;
  onOpenEvent: (event: CalendarEvent, anchor: HTMLElement) => void;
  onOpenMeeting: (m: Meeting, event: CalendarEvent | undefined, anchor: HTMLElement) => void;
}) {
  // All-day events don't consume hourly space — they'd distort the grid math
  // and rendering (00:00 midnight overlapping every AM event). They still show
  // in month view; a v2 could add a compact all-day strip above the hours here.
  const timed = useMemo(
    () => items.filter((it) => !(it.kind === "event" && it.event.isAllDay)),
    [items]
  );
  const placed = useMemo(() => packDay(day, timed), [day, timed]);
  return (
    <div
      className={cn(
        "relative flex-1 border-l border-border last:border-r",
        isToday &&
          "bg-accent/[0.07] dark:bg-accent/[0.10] before:pointer-events-none before:absolute before:inset-y-0 before:left-0 before:w-[2px] before:bg-accent v9:bg-foreground/[0.04] v9:before:bg-foreground"
      )}
    >
      {/* Hour gridlines */}
      {Array.from({ length: 24 }, (_, h) => (
        <div
          key={h}
          className="border-b border-border/60"
          style={{ height: HOUR_H }}
        />
      ))}
      {/* Meeting + event blocks */}
      {placed.map((p) => {
        const top = (p.startMin / 60) * HOUR_H;
        const height = Math.max((p.minutes / 60) * HOUR_H - 2, 18);
        const gap = 2;
        // Cap the visible lane count so a single block doesn't collapse to a
        // sliver when a day has 4+ overlapping cluster members.
        const visibleCols = Math.min(p.cols, MAX_WEEK_COLS);
        const clipped = p.col >= visibleCols;
        const overflow = p.cols - MAX_WEEK_COLS;
        // Overflow items pile into the last visible lane so they stay clickable.
        const renderCol = clipped ? visibleCols - 1 : p.col;
        const widthPct = 100 / visibleCols;
        const style = {
          top,
          height,
          left: `calc(${renderCol * widthPct}% + ${gap}px)`,
          width: `calc(${widthPct}% - ${gap * 2}px)`,
        };
        if (p.item.kind === "meeting") {
          const m = p.item.meeting;
          const pairedEvent = p.item.event;
          // `isActive` excludes upcoming/cancelled — imported blocks stay calm.
          const live = isActive(m.status);
          const badge = badgeForViewer(m, viewerRule);
          const cancelled = badge === "cancelled";
          const note = badge ? BADGE_NOTE[badge] : null;
          const baseTitle = note ? `${m.title} · ${note}` : m.title;
          const titleAttr =
            p.cols > MAX_WEEK_COLS ? `${baseTitle} (+${overflow} overlapping)` : baseTitle;
          return (
            <button
              key={`m:${m.id}`}
              // Badge-bearing blocks open the popover (record switch lives
              // there); dispatched/live/done blocks keep the click-through.
              aria-haspopup={badge !== null ? "dialog" : undefined}
              onClick={(e) =>
                badge !== null ? onOpenMeeting(m, pairedEvent, e.currentTarget) : onSelect(m.id)
              }
              title={titleAttr}
              className={cn(
                "fx-press cursor-pointer absolute overflow-hidden rounded-md border px-1.5 py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
                MEETING_BLOCK,
                // Same bar as the month chip, for the same two reasons: the
                // block already spends its ring slot on focus, and a solid
                // --accent ring is 2.79:1 on --surface-2. The block is already
                // `absolute overflow-hidden rounded-md`, so the bar positions
                // and clips without any extra classes. --selected clears 3:1 on
                // the translucent KIND_BLOCK tints too (floor 7.21:1), which a
                // ring-offset could not have guaranteed here — the offset only
                // controls the inner edge, and the outer edge is the tint.
                m.id === selectedId &&
                  "before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-selected before:content-['']"
              )}
              style={style}
            >
              <div className="flex items-center gap-1">
                {live && (
                  // Same convention as the month chip: red strictly = recording.
                  <span
                    className={cn(
                      "h-1.5 w-1.5 shrink-0 animate-pulse rounded-full",
                      m.status === "recording" ? "bg-recording" : "bg-foreground/70"
                    )}
                  />
                )}
                {visibilityOf(m) === "private" && (
                  <Lock className="h-2.5 w-2.5 shrink-0 opacity-70" />
                )}
                {/* Join badge replaces the generic calendar-source glyph so the
                    block never shows two clocks. Icons only (12px) — non-text,
                    so the tinted KIND_BLOCK surfaces stay within contrast. */}
                {badge === "will_join" ? (
                  <CalendarClock className="h-3 w-3 shrink-0 text-accent-ink" aria-hidden="true" />
                ) : badge === "wont_join" ? (
                  <Ban className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                ) : (
                  m.source === "calendar" && (
                    <CalendarClock className="h-2.5 w-2.5 shrink-0 opacity-70" />
                  )
                )}
                {/* Cancelled: solid muted title + strike (mirrors Sidebar/
                    MonthChip) — no block-level opacity, which would compound
                    with the KIND_BLOCK text alpha and fail contrast. */}
                <span
                  className={cn(
                    "truncate text-xs font-semibold leading-tight",
                    cancelled && "text-muted line-through"
                  )}
                >
                  {m.title}
                </span>
                {note && <span className="sr-only">{note}</span>}
              </div>
              {height > 30 && (
                <div className="mt-0.5 truncate text-xs opacity-80">
                  {new Date(m.startedAt).toLocaleTimeString(undefined, {
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </div>
              )}
            </button>
          );
        }
        // Event block — dashed border on all four sides, `text-foreground` on
        // `bg-surface-2` to clear 4.5:1 in dark mode.
        const ev = p.item.event;
        const declined = isSelfDeclined(ev);
        const evTitle =
          p.cols > MAX_WEEK_COLS ? `${ev.title} (+${overflow} overlapping)` : ev.title;
        return (
          <button
            key={`e:${ev.id}:${ev.start}`}
            aria-haspopup="dialog"
            onClick={(e) => onOpenEvent(ev, e.currentTarget)}
            title={evTitle}
            className="fx-press cursor-pointer absolute overflow-hidden rounded-md border border-dashed border-border bg-surface-2 px-1.5 py-1 text-left text-foreground outline-none hover:border-border-strong focus-visible:ring-2 focus-visible:ring-focus-ring"
            style={style}
          >
            <div className="flex items-center gap-1">
              <CalendarClock className="h-2.5 w-2.5 shrink-0 text-muted-foreground" />
              {/* Declined: muted title + strike (mirrors the cancelled-chip
                  treatment) — no block-level opacity, which would compound
                  with the text color and fail 4.5:1 (~3.1:1 in light mode). */}
              <span
                className={cn(
                  "truncate text-xs font-semibold leading-tight",
                  declined && "text-muted line-through"
                )}
              >
                {ev.title}
              </span>
            </div>
            {height > 30 && (
              <div className="mt-0.5 truncate text-xs text-muted-foreground">
                {new Date(ev.start).toLocaleTimeString(undefined, {
                  hour: "numeric",
                  minute: "2-digit",
                })}
              </div>
            )}
          </button>
        );
      })}
      {/* "Now" line: a horizontal line with a filled dot at the left edge. In
          the accent in the dark theme; in ink under canon v9, where the
          present is ink's and the accent is never "now" (canon §6), as are
          today's date and today's column above. */}
      {nowMin !== null && nowMin >= 0 && nowMin < 24 * 60 && (
        <div
          className="pointer-events-none absolute left-0 right-0 z-10 flex items-center"
          style={{ top: (nowMin / 60) * HOUR_H - 1 }}
          aria-hidden
        >
          <span className="h-2 w-2 -translate-x-[3px] rounded-full bg-accent shadow-[0_0_0_2px_var(--background)] v9:bg-foreground" />
          <span className="h-[2px] flex-1 bg-accent v9:bg-foreground" />
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ layout math */

interface Placed {
  item: CalendarViewItem;
  startMin: number;
  minutes: number;
  col: number;
  cols: number;
}

/**
 * Lane-pack a day's items so overlapping blocks sit side by side. Each cluster
 * of mutually-overlapping items is split into the fewest columns that fit.
 */
function packDay(day: Date, items: CalendarViewItem[]): Placed[] {
  const dayStart = startOfDay(day).getTime();
  const laid = items
    .map((item) => {
      const startMin = Math.max(0, Math.round((+item.startedAt - dayStart) / 60000));
      return { item, startMin, minutes: item.minutes, endMin: startMin + item.minutes };
    })
    .sort((a, b) => {
      if (a.startMin !== b.startMin) return a.startMin - b.startMin;
      if (a.endMin !== b.endMin) return a.endMin - b.endMin;
      // Meeting-first on same-minute + same-duration ties, matches byDayCombined.
      if (a.item.kind !== b.item.kind) return a.item.kind === "meeting" ? -1 : 1;
      return 0;
    });

  const out: Placed[] = [];
  let cluster: { item: CalendarViewItem; startMin: number; minutes: number; col: number }[] = [];
  let colEnds: number[] = [];
  let clusterEnd = -1;

  const flush = () => {
    const cols = colEnds.length || 1;
    for (const c of cluster) out.push({ ...c, cols });
    cluster = [];
    colEnds = [];
  };

  for (const it of laid) {
    if (cluster.length && it.startMin >= clusterEnd) flush();
    let col = colEnds.findIndex((end) => end <= it.startMin);
    if (col === -1) {
      col = colEnds.length;
      colEnds.push(it.endMin);
    } else {
      colEnds[col] = it.endMin;
    }
    cluster.push({ item: it.item, startMin: it.startMin, minutes: it.minutes, col });
    clusterEnd = cluster.length === 1 ? it.endMin : Math.max(clusterEnd, it.endMin);
  }
  if (cluster.length) flush();
  return out;
}

/* --------------------------------------------------------------------- labels */

function formatHour(h: number) {
  const ampm = h < 12 ? "AM" : "PM";
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour} ${ampm}`;
}

function minutesSinceMidnight(d: Date) {
  return (d.getTime() - startOfDay(d).getTime()) / 60000;
}

