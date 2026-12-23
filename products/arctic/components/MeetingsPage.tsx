"use client";
import { ArrowDown, ArrowUp, CalendarDays, ChevronLeft, ChevronRight, Circle, Globe, HardDrive, Link as LinkIcon, Lock, Mic, Monitor, ShieldCheck, Upload } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { AvatarStack } from "@brand/react/Avatar";
import { Button, buttonClass, Chip, IconButton } from "@brand/react/controls";
import Link from "next/link";
import { ButtonGroup } from "@brand/react/ButtonGroup";
import { Calendar } from "@brand/react/Calendar";
import { NowRule } from "@brand/react/Now";
import { Popover, PopoverContent, PopoverTrigger } from "@brand/react/Popover";
import { EmptyState } from "@brand/react/feedback";
import { FilterMenu, type FilterFacet } from "@brand/react/Filter";
import { List as BrandList, ListItem } from "@brand/react/List";
import { Menu, MenuContent, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "@brand/react/Popover";
import { ToggleButton } from "@brand/react/Toggle";
import { toastError } from "@brand/react/Toaster";
import { SkeletonRows } from "@brand/react/Skeleton";
import { Icon } from "@brand/react/icons";
import type { AutoJoinOverride, AutoJoinRule, Meeting, MeetingVisibility } from "@/lib/types";
import { IMPORT_ACTIVE_STATES, isActive, visibilityOf } from "@/lib/types";
import { badgeForViewer, BADGE_NOTE, overrideForDesired } from "@/lib/auto-join";
import { accessControlsVisible, accessLabel } from "@/lib/access-ui";
import { besideMeetings, type EventItem, type OwnEvent } from "@/lib/calendar-items";
import { anchorMeeting, buildSchedule, feedEdge, startOfDay, type ScheduleDay } from "@/lib/schedule";
import { clockTime, dayLabel, formatDuration, formatRelativeTime } from "@codefox/shared/format";
import { cn } from "@/lib/utils";
import { meetingOrigin, ORIGIN_META, type MeetingOrigin } from "@/lib/import/origin";
import { importSourceLine } from "./import/words";
import { useBrand } from "./Providers";
import { SyncButton } from "./SyncButton";

/** Today is always on the list, empty or not, and the list draws a stretch at a time. */

interface ScheduleFilters {
  person: string;
  owner: string;
  archived: string;
}

const ORIGIN_ICON: Record<MeetingOrigin, typeof Upload> = {
  notetaker: Mic,
  upload: Upload,
  recording: Mic,
  drive: HardDrive,
  link: LinkIcon,
  tab: Monitor,
};

function isoDay(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** "Sun 15 Nov", with the year once it is not this one. */
function shortDay(d: Date, now: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: d.getFullYear() === now.getFullYear() ? undefined : "numeric",
  }).format(d);
}
/** "December", with the year once it is not this one. */
function monthName(d: Date, now: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    month: "long",
    year: d.getFullYear() === now.getFullYear() ? undefined : "numeric",
  }).format(d);
}

const sameMonth = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth();

/**
 * Local-midnight times of the first and last day. Kept across a trip into a meeting and back, so the restored
 * scroll lands on the same days.
 */
interface FeedWindow {
  from: number;
  to: number;
  archived: boolean;
}
let lastWindow: FeedWindow | null = null;

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring";
const ON_HOVER =
  "opacity-0 transition-opacity [li:hover_&]:opacity-100 [li:focus-within_&]:opacity-100 [@media(hover:none)]:opacity-100";

interface Props {
  /** The meetings after the app-level filters; the schedule applies its archive shelf on top. */
  meetings: Meeting[];
  /** Everything the org can see: the facet options and their counts read from here. */
  allMeetings: Meeting[];
  ownEvents?: OwnEvent[];
  filters: ScheduleFilters;
  onFiltersChange: (patch: Partial<ScheduleFilters>) => void;
  loading: boolean;
  onSelect: (id: string) => void;
  onNewMeeting: () => void;
  onImport?: () => void;
  onClearFilters?: () => void;
  scrollPosRef?: RefObject<number>;
  onSynced?: () => void;
  /** Whether a calendar feeds the schedule: synced from here when it does, connected from here when not. Null until known. */
  calendarConnected?: boolean | null;
  viewerRule?: AutoJoinRule | null;
  /** Send the notetaker to one meeting or keep it out (null follows the rule again). */
  onToggleAutoJoin?: (m: Meeting, next: AutoJoinOverride | null) => Promise<void>;
  onVisibilityChange?: (m: Meeting, next: MeetingVisibility) => Promise<void>;
  authConfigured?: boolean;
  orgLabel?: string;
  currentUserId?: string;
}

const NO_EVENTS: OwnEvent[] = [];

type Row = Meeting | EventItem;
const isEvent = (row: Row): row is EventItem => "kind" in row && row.kind === "event";

const VISIBILITY_ICON = { org: Globe, admins: ShieldCheck, private: Lock } as const;
const VISIBILITY_ORDER: MeetingVisibility[] = ["org", "admins", "private"];

export function MeetingsPage({
  meetings,
  allMeetings,
  ownEvents = NO_EVENTS,
  filters,
  onFiltersChange,
  loading,
  onSelect,
  onNewMeeting,
  onImport,
  onClearFilters,
  scrollPosRef,
  onSynced,
  calendarConnected = null,
  viewerRule = null,
  onToggleAutoJoin,
  onVisibilityChange,
  authConfigured = false,
  orgLabel = "",
  currentUserId,
}: Props) {
  const brand = useBrand();
  const [members, setMembers] = useState<Record<string, string>>({});
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!authConfigured) return;
    fetch("/api/org-members", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((b: { members?: { id: string; name?: string | null; email: string }[] } | null) =>
        setMembers(Object.fromEntries((b?.members ?? []).map((u) => [u.id, u.name?.trim() || u.email]))),
      )
      .catch(() => {});
  }, [authConfigured]);

  const archivedOnly = filters.archived === "1";
  const beside = useMemo(() => besideMeetings(ownEvents, allMeetings, currentUserId), [ownEvents, allMeetings, currentUserId]);
  const visible = useMemo<Row[]>(() => {
    if (archivedOnly) return meetings.filter((m) => !!m.archivedAt);
    const events =
      filters.owner && filters.owner !== currentUserId
        ? []
        : beside.items.filter((i) => !filters.person || i.event.guests.some((g) => g.email.toLowerCase() === filters.person));
    return [...meetings.filter((m) => !m.archivedAt && !beside.replaced.has(m.id)), ...events];
  }, [meetings, archivedOnly, beside, filters.owner, filters.person, currentUserId]);
  const schedule = useMemo(
    () => buildSchedule(visible, now, { withToday: !archivedOnly }),
    [visible, now, archivedOnly],
  );
  const anchor = useMemo(() => (archivedOnly ? null : anchorMeeting(visible, now)), [visible, archivedOnly, now]);
  const todayKey = startOfDay(now).toISOString();
  const todayMs = startOfDay(now).getTime();

  const [winState, setWinState] = useState<FeedWindow | null>(() =>
    (scrollPosRef?.current ?? 0) > 0 ? lastWindow : null,
  );
  const win = useMemo<FeedWindow | null>(() => {
    if (schedule.length === 0) return null;
    if (winState && winState.archived === archivedOnly) return winState;
    const ms = (i: number) => schedule[i]!.date.getTime();
    if (archivedOnly) {
      const last = schedule.length - 1;
      return { from: ms(feedEdge(schedule, last, -1)), to: ms(last), archived: true };
    }
    const start = Math.max(0, schedule.findIndex((d) => d.date.getTime() >= todayMs));
    // Nothing from today on: open on what came before rather than on an empty day.
    if (start > 0 && schedule.slice(start).every((d) => d.items.length === 0)) {
      return { from: ms(feedEdge(schedule, start - 1, -1)), to: ms(schedule.length - 1), archived: false };
    }
    return { from: ms(start), to: ms(feedEdge(schedule, start, 1)), archived: false };
  }, [schedule, winState, archivedOnly, todayMs]);
  useEffect(() => {
    lastWindow = win;
  }, [win]);

  const shown = useMemo(
    () => (win ? schedule.filter((d) => d.date.getTime() >= win.from && d.date.getTime() <= win.to) : []),
    [schedule, win],
  );
  /** The nearest day before the stretch on the page, and after it; -1 when there is none. */
  let earlierIdx = -1;
  let laterIdx = -1;
  if (win) {
    for (let i = 0; i < schedule.length; i++) {
      const t = schedule[i]!.date.getTime();
      if (t < win.from) earlierIdx = i;
      else if (t > win.to) {
        laterIdx = i;
        break;
      }
    }
  }
  const dayMs = (i: number) => schedule[i]!.date.getTime();

  // The sticky bar's height is a CSS variable, so the day gutters and every scroll target clear it.
  const frameRef = useRef<HTMLElement | null>(null);
  const barRef = useRef<HTMLElement | null>(null);
  const nowRef = useRef<HTMLLIElement | null>(null);
  const topRef = useRef<HTMLLIElement | null>(null);
  const bottomRef = useRef<HTMLLIElement | null>(null);
  const dayRefs = useRef(new Map<string, HTMLLIElement>());
  const jumped = useRef(false);
  /** History loads by itself only once the reader has scrolled; opening on today must not pull it in. */
  const armed = useRef(false);
  /** The scroll height before earlier days went in on top, so the view stays on what was read. */
  const prepend = useRef<{ height: number; top: number } | null>(null);
  /** A scroll that waits for its day to be drawn (and for a closing popover to hand focus back). */
  const [pending, setPending] = useState<{ key: string | null; behavior: ScrollBehavior } | null>(null);
  const [away, setAway] = useState<"up" | "down" | null>(null);
  const [topDay, setTopDay] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  useLayoutEffect(() => {
    const bar = barRef.current;
    const frame = frameRef.current;
    if (!bar || !frame) return;
    const sync = () => frame.style.setProperty("--bar", `${bar.offsetHeight}px`);
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(bar);
    return () => ro.disconnect();
  }, []);

  useLayoutEffect(() => {
    const p = prepend.current;
    const el = frameRef.current;
    if (!p || !el) return;
    prepend.current = null;
    el.scrollTop = p.top + (el.scrollHeight - p.height);
  }, [win?.from]);

  const readPosition = useCallback(() => {
    const el = frameRef.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top + (barRef.current?.offsetHeight ?? 0);
    let current: string | null = null;
    for (const day of shown) {
      const node = dayRefs.current.get(day.key);
      if (!node) continue;
      if (node.getBoundingClientRect().top <= top + 1) current = day.key;
      else break;
    }
    setTopDay(current ?? shown[0]?.key ?? null);
    const n = nowRef.current;
    if (!n) {
      setAway(null);
      return;
    }
    const r = n.getBoundingClientRect();
    const bottom = el.getBoundingClientRect().bottom;
    setAway(r.bottom < top ? "up" : r.top > bottom ? "down" : null);
  }, [shown]);

  /** Today's heading at the top, unless the now-line would then fall below the fold: then the line in the middle. */
  const scrollToNow = useCallback((behavior: ScrollBehavior) => {
    const frame = frameRef.current;
    const day = dayRefs.current.get(todayKey);
    if (!frame || !day) return;
    const line = nowRef.current;
    if (line && line.offsetTop - day.offsetTop > frame.clientHeight * 0.5) {
      line.scrollIntoView({ behavior, block: "center" });
    } else {
      day.scrollIntoView({ behavior, block: "start" });
    }
  }, [todayKey]);

  useEffect(() => {
    if (!pending) return;
    const id = requestAnimationFrame(() => {
      if (pending.key === null) scrollToNow(pending.behavior);
      else dayRefs.current.get(pending.key)?.scrollIntoView({ behavior: pending.behavior, block: "start" });
      setPending(null);
    });
    return () => cancelAnimationFrame(id);
  }, [pending, shown, scrollToNow]);

  const jumpToNow = useCallback((behavior: ScrollBehavior = "smooth") => {
    // A date jump may have moved the stretch off today; the first stretch has it.
    if (win && !win.archived && (todayMs < win.from || todayMs > win.to)) setWinState(null);
    setPending({ key: null, behavior });
  }, [win, todayMs]);

  const goToDay = (i: number) => {
    const day = schedule[i];
    if (!day || !win) return;
    const t = day.date.getTime();
    if (t < win.from || t > win.to) {
      if (i === earlierIdx) setWinState({ ...win, from: t });
      else if (i === laterIdx) setWinState({ ...win, to: t });
      else setWinState({ archived: win.archived, from: t, to: dayMs(feedEdge(schedule, i, 1)) });
    }
    setPending({ key: day.key, behavior: "smooth" });
  };

  const stepDay = (dir: -1 | 1) => {
    const i = schedule.findIndex((d) => d.key === topDay);
    goToDay(Math.min(schedule.length - 1, Math.max(0, (i === -1 ? 0 : i) + dir)));
  };

  /** A day off the calendar: that day, or the first one after it with meetings, or the last. */
  const jumpToDate = (iso: string) => {
    setPickerOpen(false);
    const [y, m, d] = iso.split("-").map(Number);
    const target = new Date(y!, m! - 1, d!).getTime();
    const i = schedule.findIndex((x) => x.date.getTime() >= target);
    goToDay(i === -1 ? schedule.length - 1 : i);
  };

  const loadLater = useCallback(() => {
    if (!win || laterIdx === -1) return;
    setWinState({ ...win, to: schedule[feedEdge(schedule, laterIdx, 1)]!.date.getTime() });
  }, [win, laterIdx, schedule]);

  const loadEarlier = useCallback(() => {
    const el = frameRef.current;
    if (!win || earlierIdx === -1 || !el) return;
    prepend.current = { height: el.scrollHeight, top: el.scrollTop };
    setWinState({ ...win, from: schedule[feedEdge(schedule, earlierIdx, -1)]!.date.getTime() });
  }, [win, earlierIdx, schedule]);

  // A fresh observer per stretch reports its edges at once, so a short stretch fills the screen without a
  // scroll.
  useEffect(() => {
    const root = frameRef.current;
    if (!root) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          if (e.target === bottomRef.current) loadLater();
          else if (e.target === topRef.current && armed.current) loadEarlier();
        }
      },
      { root, rootMargin: "600px 0px" },
    );
    if (bottomRef.current) io.observe(bottomRef.current);
    if (topRef.current) io.observe(topRef.current);
    return () => io.disconnect();
  }, [loadLater, loadEarlier]);

  // Only on the first settled load: a filter must not move the view, and coming back from a meeting restores it.
  useEffect(() => {
    if (loading || jumped.current) return;
    const el = frameRef.current;
    if (!el) return;
    jumped.current = true;
    const saved = scrollPosRef?.current ?? 0;
    if (saved > 0) {
      el.scrollTop = saved;
      armed.current = true;
    } else jumpToNow("instant");
    readPosition();
  }, [loading, schedule, scrollPosRef, jumpToNow, readPosition]);

  // Keeps the arrow and the day label right as the clock moves the line.
  useEffect(() => {
    readPosition();
  }, [readPosition]);

  // T jumps to now, the key a calendar uses for it, unless typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "t" || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (document.querySelector("[role=dialog]")) return;
      e.preventDefault();
      jumpToNow();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [jumpToNow]);

  const onFrameScroll = () => {
    const el = frameRef.current;
    if (!el) return;
    if (scrollPosRef) scrollPosRef.current = el.scrollTop;
    if (el.scrollTop > 400) armed.current = true;
    readPosition();
  };

  /** Counted over every visible meeting, not over what the filters left. */
  const facets = useMemo<FilterFacet[]>(() => {
    const facets: FilterFacet[] = [];

    const ownerCounts = new Map<string, number>();
    for (const m of allMeetings) {
      if (m.createdBy) ownerCounts.set(m.createdBy, (ownerCounts.get(m.createdBy) ?? 0) + 1);
    }
    if (authConfigured && ownerCounts.size >= 1) {
      facets.push({
        name: "owner",
        label: "Owner",
        options: [...ownerCounts.entries()]
          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
          .map(([id, count]) => ({ value: id, label: members[id] ?? "Unknown member", hint: count, avatar: true })),
        search: true,
      });
    }

    const personCounts = new Map<string, { label: string; count: number }>();
    for (const m of allMeetings) {
      for (const a of m.invitedAttendees ?? []) {
        const email = a.email.toLowerCase();
        const seen = personCounts.get(email);
        if (seen) seen.count += 1;
        else personCounts.set(email, { label: a.displayName || a.email, count: 1 });
      }
    }
    if (personCounts.size >= 1) {
      facets.push({
        name: "person",
        label: "With",
        options: [...personCounts.entries()]
          .sort((a, b) => b[1].count - a[1].count || a[1].label.localeCompare(b[1].label))
          .map(([email, { label, count }]) => ({ value: email, label, hint: count, avatar: true })),
        search: true,
      });
    }

    facets.push({
      name: "archived",
      label: "Archive",
      anyLabel: "Active",
      options: [{ value: "1", label: "Archived" }],
    });
    return facets;
  }, [allMeetings, members, authConfigured]);

  const facetValue = useMemo(
    () => ({
      person: filters.person,
      owner: filters.owner,
      archived: filters.archived,
    }),
    [filters.person, filters.owner, filters.archived],
  );
  const anyFacet = Boolean(filters.person || filters.owner || archivedOnly);

  const isOwner = (m: Meeting) => !!m.createdBy && m.createdBy === currentUserId;
  const ownerName = (m: Meeting) => (!m.createdBy ? null : isOwner(m) ? "You" : (members[m.createdBy] ?? null));

  const joinControl = (m: Meeting) => {
    const badge = badgeForViewer(m, viewerRule);
    if (badge === "cancelled") return <Chip size="sm" tone="quiet">{BADGE_NOTE.cancelled}</Chip>;
    if (badge !== "will_join" && badge !== "wont_join") return null;
    const joining = badge === "will_join";
    if (!onToggleAutoJoin || !viewerRule) {
      return <Chip size="sm" tone={joining ? "accent" : "quiet"}>{BADGE_NOTE[badge]}</Chip>;
    }
    const toggle = (
      <ToggleButton
        size="sm"
        pressed={joining}
        icon={<Icon name="bot" className="h-3.5 w-3.5" aria-hidden="true" />}
        label={BADGE_NOTE[badge]}
        title={joining ? "The notetaker will join. Click to keep it out." : "The notetaker won't join. Click to send it."}
        onPressedChange={(next) => {
          onToggleAutoJoin(m, overrideForDesired(m, viewerRule, next)).catch((err) =>
            toastError("Couldn't change whether the notetaker joins", err),
          );
        }}
      />
    );
    return joining ? toggle : <span className={ON_HOVER}>{toggle}</span>;
  };

  const originChip = (m: Meeting) => {
    if (!m.import && m.source !== "tab") return null;
    const origin = meetingOrigin(m);
    const OriginIcon = ORIGIN_ICON[origin];
    return (
      <Chip size="sm" tone="quiet" title={m.import ? importSourceLine(m.import) : ORIGIN_META[origin].label} icon={<OriginIcon className="h-3 w-3" />}>
        {ORIGIN_META[origin].short}
      </Chip>
    );
  };

  /** A recording is the norm and goes unsaid. */
  const outcomeChip = (m: Meeting) => {
    if (m.import && IMPORT_ACTIVE_STATES.includes(m.import.state)) return <Chip size="sm" tone="warning">Importing</Chip>;
    if (m.import?.state === "failed") return <Chip size="sm" tone="danger" title={m.import.error || "The import did not finish."}>Import failed</Chip>;
    if (m.status === "failed") return <Chip size="sm" tone="danger" title={m.failureReason || "The notetaker couldn't record this call."}>Failed</Chip>;
    if (m.status === "not_recorded") return <Chip size="sm" tone="quiet">Not recorded</Chip>;
    if (m.import?.state === "done" || (m.source === "tab" && m.status === "done")) return originChip(m);
    return null;
  };

  const accessControl = (m: Meeting) => {
    const level = visibilityOf(m);
    const Icon = VISIBILITY_ICON[level];
    const label = accessLabel(m.visibility, orgLabel, m.sharedWith);
    if (!onVisibilityChange || !accessControlsVisible({ authConfigured, isOwner: isOwner(m) })) {
      return level === "org" ? null : <Icon className={cn("h-3.5 w-3.5 shrink-0 text-muted-foreground", ON_HOVER)} aria-label={label} />;
    }
    return (
      <Menu>
        <MenuTrigger asChild>
          <IconButton aria-label={`Who can see this: ${label}`} title={label} className={ON_HOVER}>
            <Icon className="h-3.5 w-3.5" />
          </IconButton>
        </MenuTrigger>
        <MenuContent align="end" aria-label="Who can see this meeting" className="w-64">
          <MenuLabel>Who can see this meeting</MenuLabel>
          <MenuRadioGroup
            value={level}
            onValueChange={(next) => {
              if (next === level) return;
              onVisibilityChange(m, next as MeetingVisibility).catch((err) => toastError("Couldn't change who can see this", err));
            }}
          >
            {VISIBILITY_ORDER.map((v) => {
              const VIcon = VISIBILITY_ICON[v];
              return (
                <MenuRadioItem key={v} value={v} textValue={accessLabel(v, orgLabel)}>
                  <span className="flex items-center gap-2">
                    <VIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate">{accessLabel(v, orgLabel)}</span>
                  </span>
                </MenuRadioItem>
              );
            })}
          </MenuRadioGroup>
        </MenuContent>
      </Menu>
    );
  };

  const eventRow = (item: EventItem) => {
    const { event } = item;
    const ended = !item.allDay && new Date(item.startedAt).getTime() + item.durationSec * 1000 < now.getTime();
    const length = item.durationSec > 0 ? formatDuration(item.durationSec, { minutes: true }) : null;
    const open = event.href ? { href: event.href, target: "_blank", rel: "noreferrer" } : {};
    return (
      <ListItem
        key={item.id}
        {...open}
        title={item.title}
        sub={[length && length !== "0m" ? length : null, event.location].filter(Boolean).join(" · ") || undefined}
        className="max-sm:[&_.fx-list-title]:line-clamp-2 max-sm:[&_.fx-list-title]:whitespace-normal"
        lead={
          <span className={cn("w-11 shrink-0 text-sm tabular-nums", ended ? "text-muted-foreground" : "font-medium text-foreground")}>
            {item.allDay ? "All day" : clockTime(item.startedAt)}
          </span>
        }
        meta={event.guests.length > 1 ? <AvatarStack people={event.guests.slice(0, 12).map((g) => ({ name: g.name, image: null }))} max={3} /> : undefined}
        trail={<CalendarDays className="h-3.5 w-3.5 text-muted-foreground" aria-label="From your calendar. Only you see it." />}
      />
    );
  };

  const rowOf = (row: Row) => (isEvent(row) ? eventRow(row) : meetingRow(row));

  const meetingRow = (m: Meeting) => {
    const live = isActive(m.status);
    const cancelled = m.status === "cancelled";
    const endAt = new Date(new Date(m.startedAt).getTime() + m.durationSec * 1000);
    const ended = !live && (m.durationSec > 0 ? endAt : new Date(m.startedAt)).getTime() < now.getTime();
    // What the call really ran when the notetaker timed it, else the scheduled slot.
    const lengthSec = m.callSec || m.durationSec;
    const length = lengthSec > 0 ? formatDuration(lengthSec, { minutes: true }) : null;
    const owner = ownerName(m);
    const attendees = (m.invitedAttendees?.length
      ? m.invitedAttendees.filter((a) => a.responseStatus !== "declined").map((a) => ({ name: a.displayName || a.email, image: a.image ?? null }))
      : m.participants.map((name) => ({ name, image: null }))
    ).slice(0, 12);
    const sub = [length && length !== "0m" ? length : null, owner]
      .filter(Boolean)
      .join(" · ");
    return (
      <ListItem
        key={m.id}
        title={m.title}
        sub={sub}
        onSelect={() => onSelect(m.id)}
        attention={live}
        className={cn("max-sm:[&_.fx-list-title]:line-clamp-2 max-sm:[&_.fx-list-title]:whitespace-normal", cancelled && "[&_.fx-list-title]:text-muted [&_.fx-list-title]:line-through")}
        lead={
          <span className={cn("w-11 shrink-0 text-sm tabular-nums", ended ? "text-muted-foreground" : "font-medium text-foreground")}>
            {clockTime(m.startedAt)}
          </span>
        }
        meta={attendees.length > 1 ? <AvatarStack people={attendees} max={3} /> : undefined}
        trail={
          <span className="flex flex-wrap items-center justify-end gap-1.5">
            {live && (
              <Chip size="sm" tone="danger">
                <Circle className="h-2 w-2 animate-pulse fill-current" aria-hidden="true" />
                {m.status === "recording" ? "Recording" : "In call"}
              </Chip>
            )}
            {outcomeChip(m)}
            {accessControl(m)}
            {joinControl(m)}
          </span>
        }
      />
    );
  };

  const nowContext = (): string => {
    if (!anchor) return "Nothing coming up";
    if (!isEvent(anchor) && isActive(anchor.status)) return `${anchor.title} is on now`;
    const startsToday = startOfDay(new Date(anchor.startedAt)).toISOString() === todayKey;
    const label = dayLabel(anchor.startedAt, { now });
    const when = startsToday
      ? formatRelativeTime(anchor.startedAt, { now })
      : `${label === "Tomorrow" ? "tomorrow" : label} at ${clockTime(anchor.startedAt)}`;
    return `Next: ${anchor.title}, ${when}`;
  };

  const nowLine = (
    <li key="now" role="presentation" ref={nowRef} className="scroll-mt-[var(--bar)] px-4 py-2">
      <NowRule
        label={`Now ${clockTime(now)}`}
        aria-label={`Now, ${clockTime(now)}`}
        className="[--fx-ink:var(--danger-fill)] after:border-t-2 [&_.fx-now-tag]:text-danger-fill-foreground"
      >
        {nowContext()}
      </NowRule>
    </li>
  );

  /**
   * The now-line goes before the first meeting that has not finished, after the last when all are over, alone
   * when the day is empty.
   */
  const dayBlock = (day: ScheduleDay<Row>) => {
    const today = day.when === "today";
    const past = day.when === "past";
    const rows = day.items.flatMap((m) => (today && anchor?.id === m.id ? [nowLine, rowOf(m)] : [rowOf(m)]));
    if (today && !day.items.some((m) => m.id === anchor?.id)) rows.push(nowLine);
    const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "short" }).format(day.date);
    return (
      <li
        key={day.key}
        ref={(el) => {
          if (el) dayRefs.current.set(day.key, el);
          else dayRefs.current.delete(day.key);
        }}
        data-day={isoDay(day.date)}
        data-when={day.when}
        aria-label={day.label}
        className={cn(
          "grid scroll-mt-[var(--bar)] grid-cols-[minmax(0,1fr)] border-b border-border md:grid-cols-[7.5rem_minmax(0,1fr)]",
          today && "bg-surface",
        )}
      >
        <div className={cn("sticky top-[var(--bar)] z-10 border-b border-border md:border-b-0", today ? "bg-surface" : "bg-background md:bg-transparent")}>
          <div className="flex items-center gap-2 px-4 py-2.5">
            <span
              className={cn(
                "grid h-7 min-w-7 place-items-center rounded-full text-sm font-semibold tabular-nums",
                today ? "bg-danger-fill px-1.5 text-danger-fill-foreground" : past ? "text-muted-foreground" : "text-foreground",
              )}
            >
              {day.date.getDate()}
            </span>
            <span className={cn("text-sm", past ? "text-muted-foreground" : "text-foreground")}>
              {weekday}
            </span>
            {!sameMonth(day.date, now) && (
              <span className="text-sm text-accent-ink">
                {new Intl.DateTimeFormat("en-GB", { month: "short" }).format(day.date)}
              </span>
            )}
          </div>
        </div>
        <ul role="list" aria-label={day.label} className="fx-list-group-items min-w-0">
          {today && day.items.length === 0 && (
            <li role="presentation" className="flex flex-wrap items-center gap-3 px-4 pt-3 text-sm text-muted-foreground">
              Nothing on the calendar today.
              {!anchor && (
                <Button size="sm" onClick={onNewMeeting}>
                  New meeting
                </Button>
              )}
            </li>
          )}
          {rows}
        </ul>
      </li>
    );
  };

  const monthHeading = (day: ScheduleDay<Row>) => (
    <li key={`month-${day.key}`} role="presentation" className="border-b border-border px-4 pb-2 pt-6">
      <h2 className="font-display text-xl font-semibold text-accent-ink">{monthName(day.date, now)}</h2>
    </li>
  );

  const meetingList =
    loading && allMeetings.length === 0 ? (
      <div className="px-4 pt-4 sm:px-6">
        <SkeletonRows rows={5} />
      </div>
    ) : visible.length === 0 && !anyFacet ? (
      <div className="px-4 pt-6 sm:px-6"><EmptyState
        hint={`Send ${brand.name} into your first meeting.`}
        action={
          <span className="flex flex-wrap items-center justify-center gap-2">
            <Button size="sm" onClick={onNewMeeting}>Start a meeting</Button>
            {onImport && <Button variant="ghost" size="sm" onClick={onImport}>Import a recording</Button>}
          </span>
        }
      /></div>
    ) : visible.length === 0 ? (
      <div className="px-4 pt-6 sm:px-6"><EmptyState
        filtered
        hint="No meetings match your filters"
        action={
          <Button variant="ghost" size="sm" onClick={() => onClearFilters?.()}>
            Clear filters
          </Button>
        }
      /></div>
    ) : (
      <>
        <BrandList label={archivedOnly ? "Archived meetings" : "Meetings"} roving className="px-0! pt-0! pb-24 [&_.fx-list-item]:px-4">
          {earlierIdx >= 0 && (
            <li role="presentation" ref={topRef} className="flex justify-center border-b border-border px-4 py-2">
              <Button variant="ghost" size="sm" onClick={loadEarlier}>
                <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                Earlier meetings
              </Button>
            </li>
          )}
          {shown.flatMap((day, i) => {
            const prev = shown[i - 1];
            const newMonth = prev ? !sameMonth(prev.date, day.date) : !sameMonth(day.date, now);
            return newMonth ? [monthHeading(day), dayBlock(day)] : [dayBlock(day)];
          })}
          {laterIdx >= 0 ? (
            <li role="presentation" ref={bottomRef} aria-label="Loading more meetings" className="px-4 py-3">
              <SkeletonRows rows={2} />
            </li>
          ) : (
            !archivedOnly && (
              <li role="presentation" className="px-4 py-6 text-center text-sm text-muted-foreground">
                Nothing further on the calendar.
              </li>
            )
          )}
        </BrandList>
        {/* Off screen: the way back to the now-line. */}
        <div className="pointer-events-none sticky bottom-5 flex justify-center">
          {away && (
            <button
              type="button"
              onClick={() => jumpToNow()}
              className={cn(
                "fx-press pointer-events-auto flex cursor-pointer items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1.5 text-xs font-medium text-foreground shadow-md hover:bg-surface-2",
                FOCUS,
              )}
            >
              {away === "up" ? <ArrowUp className="h-3.5 w-3.5 text-danger" aria-hidden="true" /> : <ArrowDown className="h-3.5 w-3.5 text-danger" aria-hidden="true" />}
              Back to now
            </button>
          )}
        </div>
      </>
    );

  const showNav = !archivedOnly && visible.length > 0;
  const topDate = shown.find((d) => d.key === topDay)?.date ?? startOfDay(now);

  return (
    <main ref={frameRef} onScroll={onFrameScroll} className="min-h-0 flex-1 overflow-y-auto [--bar:3.5rem]">
      <header
        ref={barRef}
        className="sticky top-0 z-20 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-background px-4 py-2.5 sm:px-6"
      >
        <h1 className="font-display text-lg font-semibold text-foreground max-sm:sr-only">
          {archivedOnly ? "Archive" : "Meetings"}
        </h1>
        {showNav && (
          <div className="flex items-center gap-2">
            <ButtonGroup label="Move through your meetings" size="sm">
              <IconButton variant="secondary" aria-label="Previous day" title="Previous day" onClick={() => stepDay(-1)}>
                <ChevronLeft className="h-4 w-4" />
              </IconButton>
              <Button variant="secondary" size="sm" onClick={() => jumpToNow()} title="Jump to now (T)">
                Today
              </Button>
              <IconButton variant="secondary" aria-label="Next day" title="Next day" onClick={() => stepDay(1)}>
                <ChevronRight className="h-4 w-4" />
              </IconButton>
            </ButtonGroup>
            <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
              <PopoverTrigger asChild>
                <IconButton aria-label={`Go to a date, showing ${shortDay(topDate, now)}`} title="Go to a date">
                  <CalendarDays className="h-4 w-4" />
                </IconButton>
              </PopoverTrigger>
              <PopoverContent align="start" aria-label="Go to a date" className="fx-date-popover">
                <Calendar value={isoDay(topDate)} today={isoDay(now)} onValueChange={jumpToDate} size="sm" />
              </PopoverContent>
            </Popover>
          </div>
        )}
        <div className="ml-auto flex items-center gap-2">
          <FilterMenu
            facets={facets}
            value={facetValue}
            onValueChange={(next) => onFiltersChange(next as Partial<ScheduleFilters>)}
            size="sm"
          />
          {calendarConnected === true && <SyncButton onSynced={onSynced} />}
          {calendarConnected === false && (
            <Link href="/settings/calendar" className={buttonClass({ variant: "secondary", size: "sm" })}>
              Connect a calendar
            </Link>
          )}
        </div>
      </header>

      {meetingList}
    </main>
  );
}
