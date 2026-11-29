"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { Avatar } from "@brand/react/Avatar";
import { buttonClass } from "@brand/react/controls";
import { MonthView, type CalendarEvent } from "@brand/react/CalendarViews";
import type { TagHue } from "@brand/react/Marks";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@brand/react/Popover";
import { toast } from "@brand/react/Toaster";
import { cx } from "@/components/ui";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import type { Hue } from "@/common/tones";
import { moveCalendarCardAction } from "@/app/(crm)/calendar-actions";
import type { CalendarList } from "@/modules/calendar/service";
import {
  addDays,
  addMonths,
  formatDay,
  firstOfWeek,
  monthTitle,
  type CalendarRange,
} from "@/modules/calendar/days";

interface CalendarChip {
  id: string;
  href: string;
  title: string;
  /** Its day of the field on screen, YYYY-MM-DD on the business clock. */
  day: string;
  /** The owner's face, else the record's own (a contact, a company). */
  face: { name: string; image?: string | null } | null;
  /** Its stage's colour, where it has one. */
  hue?: Hue | null;
  /** A drop may change its date (the field is editable and this record allows it). */
  movable: boolean;
}

/**
 * A list as a calendar (Corwin, Twenty has one beside its table and
 * kanban): the records on the days of one of their dates, a month or a week
 * at a time, Monday first, today marked. Dropping a card on another day sets
 * the date through its record page's own save; a refusal puts it back and
 * says why. The date, the month and the week are the URL's (`date`, `month`,
 * `week`), so a saved view keeps the date. A phone gets an agenda by day.
 */
export function RecordCalendar({
  list,
  field,
  fields,
  range,
  today,
  chips,
  capped,
}: {
  list: CalendarList;
  field: { key: string; label: string; editable: boolean };
  /** What the Date menu offers. */
  fields: { key: string; label: string }[];
  range: CalendarRange;
  today: string;
  chips: CalendarChip[];
  /** The rows hit the cap: some days are missing cards. */
  capped: number | null;
}) {
  const search = useSearchParams();
  const path = usePathname();
  const [pending, start] = useTransition();
  // Where a dropped card sits until the page answers; the answer redraws the calendar.
  const [moved, setMoved] = useState<Record<string, string>>({});
  useEffect(() => setMoved({}), [chips]);

  // A record on a day is an all-day event of the suite's calendar: a link to its record, with the owner's face, draggable where its date can change.
  const events = useMemo<CalendarEvent[]>(
    () =>
      chips
        .filter((c) => c.day >= range.from && c.day <= range.to)
        .map((c) => {
          const day = moved[c.id] ?? c.day;
          return {
            id: c.id,
            title: c.title,
            start: day,
            end: addDays(day, 1),
            allDay: true,
            kind: { label: field.label, hue: (c.hue === "gray" || !c.hue ? "grey" : c.hue) as TagHue },
            href: c.href,
            lead: c.face ? <Avatar name={c.face.name} image={c.face.image} size="xs" /> : undefined,
            movable: field.editable && c.movable,
          };
        }),
    [chips, moved, range.from, range.to, field.label, field.editable],
  );

  const here = (change: Record<string, string | null>) => {
    const next = new URLSearchParams(search.toString());
    for (const [key, value] of Object.entries(change)) {
      if (value === null) next.delete(key);
      else next.set(key, value);
    }
    return `${path}?${next.toString()}`;
  };
  const week = range.week;
  const prevHref = week ? here({ week: addDays(week, -7), month: null }) : here({ month: addMonths(range.month, -1), week: null });
  const nextHref = week ? here({ week: addDays(week, 7), month: null }) : here({ month: addMonths(range.month, 1), week: null });
  const todayHref = week ? here({ week: firstOfWeek(today), month: null }) : here({ month: null, week: null });
  // Week opens on today's week when today is in the month on screen, else on the month's first.
  const weekStart = today.startsWith(range.month) ? today : `${range.month}-01`;
  const modeHref = (mode: "month" | "week") =>
    mode === "week" ? here({ week: firstOfWeek(weekStart), month: null }) : here({ month: range.month, week: null });
  const title = week ? `${formatDay(week)} to ${formatDay(addDays(week, 6))}` : monthTitle(range.month);

  const drop = (event: CalendarEvent, day: string) => {
    const chip = chips.find((c) => c.id === event.id);
    if (!chip || (moved[chip.id] ?? chip.day) === day) return;
    setMoved((prev) => ({ ...prev, [chip.id]: day }));
    start(async () => {
      const result = await moveCalendarCardAction(list, chip.id, field.key, day);
      if (result.error) {
        setMoved((prev) => {
          const next = { ...prev };
          delete next[chip.id];
          return next;
        });
        toast(result.error, { tone: "danger" });
      }
    });
  };

  return (
    <div data-calendar={range.mode}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 items-center gap-2">
          <Link href={prevHref} scroll={false} aria-label={week ? "Previous week" : "Previous month"} className={buttonClass({ variant: "secondary", size: "sm" })}>
            <ChevronLeft className="size-4" aria-hidden />
          </Link>
          <Link href={todayHref} scroll={false} className={buttonClass({ variant: "secondary", size: "sm" })}>
            Today
          </Link>
          <Link href={nextHref} scroll={false} aria-label={week ? "Next week" : "Next month"} className={buttonClass({ variant: "secondary", size: "sm" })}>
            <ChevronRight className="size-4" aria-hidden />
          </Link>
          <h2 className="ms-1 truncate text-base font-semibold tabular-nums">{title}</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Menu>
            <MenuTrigger className={buttonClass({ variant: "secondary", size: "sm" })} data-date-field="">
              <CalendarDays className="size-4" aria-hidden />
              <span className="text-muted-foreground">Date</span>
              <span className="max-w-48 truncate">{field.label}</span>
              <ChevronDown className="size-4" aria-hidden />
            </MenuTrigger>
            <MenuContent aria-label="Date" align="end" className="w-64 max-w-[calc(100vw-2rem)]">
              {fields.map((f) => (
                <MenuItem key={f.key} asChild>
                  <Link href={here({ date: f.key })} aria-current={f.key === field.key ? "true" : undefined}>
                    <Check className={cx("size-4", f.key !== field.key && "invisible")} aria-hidden />
                    <span className="truncate">{f.label}</span>
                  </Link>
                </MenuItem>
              ))}
            </MenuContent>
          </Menu>
          <SegmentedLinks
            label="Calendar range"
            value={range.mode}
            href={modeHref}
            options={[
              { value: "month", label: "Month" },
              { value: "week", label: "Week" },
            ]}
          />
        </div>
      </div>
      {/* Drawn even when empty, so a date that cannot move does not lift the grid (and the skeleton matches). */}
      <p className="mb-2 min-h-5 text-xs text-muted-foreground">
        {capped ? `Showing the first ${capped.toLocaleString("en-GB")}. Narrow the filters to see every day in full. ` : null}
        {field.editable ? <span className="max-sm:hidden pointer-coarse:hidden">Drag a card to another day to change its “{field.label}”.</span> : null}
      </p>

      <MonthView
        month={range.month}
        week={week ?? undefined}
        weekStartsOn={1}
        legend={false}
        timeZone="UTC"
        now={Date.parse(`${today}T12:00:00Z`)}
        label={title}
        events={events}
        empty="Nothing on these days."
        onMoveEvent={field.editable ? drop : undefined}
      />

      {pending
        ? createPortal(
            <div className="pointer-events-none fixed right-4 bottom-4 z-40 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground shadow-lg v9:bg-[var(--fx-ink)] v9:text-[var(--fx-surface)]">
              Saving…
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
