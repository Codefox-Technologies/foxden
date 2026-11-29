"use client";

import {
  useEffect,
  useMemo,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  ArrowUpRight,
  Calendar,
  MapPin,
  Users,
  X,
} from "lucide-react";
import { Popover, PopoverContent } from "@brand/react/Popover";
import { Button, IconButton } from "@brand/react/controls";
import { GoogleMark, MicrosoftMark } from "@brand/react/icons";
import { AttendeeAvatar } from "@/components/ui/AttendeeAvatar";
import { cn } from "@/lib/utils";
import { Switch } from "@brand/react/Choice";
import type { CalendarEvent } from "@/lib/calendar";
import { joinBadgeOf, overrideForDesired } from "@/lib/auto-join";
import type { AutoJoinOverride, AutoJoinRule, Meeting } from "@/lib/types";
import { useBrand } from "@/components/Providers";
import { toastError } from "@brand/react/Toaster";

/**
 * Which calendar an event's own link opens, read off the link's host: a
 * Microsoft event's `webLink` (carried in `htmlLink`) is Outlook on the web,
 * anything else this popover opens is Google Calendar. Named with its mark.
 */
function calendarAppOf(link: string): "Outlook" | "Google Calendar" {
  try {
    const host = new URL(link).hostname.toLowerCase();
    return host.startsWith("outlook.") || host.endsWith(".outlook.com") ? "Outlook" : "Google Calendar";
  } catch {
    return "Google Calendar";
  }
}

/**
 * Anchored details card for a Google Calendar event chip — and, since the
 * import-ahead sync, for the Meeting row an event materializes into. Wraps the
 * T4 `Popover` primitive with event-shaped contents: title / time / organizer /
 * attendees / description / location / actions (Join · Send bot · Open in
 * Google Calendar). When a paired `meeting` is present the popover becomes the
 * meeting's control surface too: a join-status pill plus a "Record this
 * meeting" switch that writes the per-meeting `autoJoinOverride`.
 *
 * Consciously boring on PII: attendee emails only ever render into the DOM (as
 * text or as the native `title` attribute); this file never logs or forwards
 * them. Description is text-only — no `dangerouslySetInnerHTML`.
 */

export interface EventDetailsPopoverProps {
  /**
   * Event to render. May be `null` when a paired `meeting` exists but its
   * source event fell out of the fetched window; both `null` closes the
   * popover (renders nothing).
   */
  event: CalendarEvent | null;
  /**
   * Meeting row already materialized from this event (import-ahead sync or a
   * manual dispatch). Drives the join-status pill + record switch; also the
   * fallback source for title/time/organizer when `event` is absent.
   */
  meeting?: Meeting;
  /**
   * The viewer's own connection-level auto-join rule. `null` = not yet known
   * (still loading) — join controls stay hidden rather than guessing.
   */
  viewerRule?: AutoJoinRule | null;
  /**
   * True when the signed-in user owns `meeting` (`createdBy` matches the
   * session user). The record switch is owner-only; computed by the parent
   * because the popover has no session access of its own.
   */
  isOwner?: boolean;
  /**
   * Persist a per-meeting override. `next` is the override that flips the
   * outcome vs the owner's rule — or `null` to clear it (follow the rule
   * again). Must reject on failure so the popover can surface the error.
   */
  onToggleAutoJoin?: (m: Meeting, next: AutoJoinOverride | null) => Promise<void>;
  anchorRef: RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  /** When present + `event.meetingUrl` is set (and there is no meeting row
   *  yet), shows the "Send Arctic bot" action. */
  onSendBot?: (event: CalendarEvent) => Promise<void> | void;
  /**
   * Optional handler fired when an attendee avatar is clicked. Receives the
   * clicked element so the parent can anchor a follow-up PersonPopover to it.
   */
  onOpenPerson?: (email: string, anchor: HTMLElement) => void;
}

const DATE_FMT = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
});

const TIME_FMT = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});

/**
 * Format an event's time range for the popover header. Uses `Intl` only so we
 * don't add a date-fns dep for one call site.
 *
 * - Non-all-day, same day:  `Wed, Jul 24 · 2:00 – 3:00 PM`
 * - Non-all-day, cross day: `Wed, Jul 24 2:00 PM – Thu, Jul 25 10:00 AM`
 * - All-day, single:        `Wed, Jul 24 · All day`
 * - All-day, multi:         `Wed, Jul 24 – Fri, Jul 26 · All day`
 */
function formatEventTime(startISO: string, endISO: string, isAllDay: boolean): string {
  const start = new Date(startISO);
  const end = new Date(endISO);
  if (isAllDay) {
    // Google returns all-day `end` as the day AFTER the last inclusive day.
    // Subtract a day for display so a Wed→Thu event doesn't read as "through Thu".
    const inclusiveEnd = new Date(end.getTime() - 86_400_000);
    if (start.toDateString() === inclusiveEnd.toDateString()) {
      return `${DATE_FMT.format(start)} · All day`;
    }
    return `${DATE_FMT.format(start)} – ${DATE_FMT.format(inclusiveEnd)} · All day`;
  }
  if (start.toDateString() === end.toDateString()) {
    return `${DATE_FMT.format(start)} · ${TIME_FMT.format(start)} – ${TIME_FMT.format(end)}`;
  }
  return `${DATE_FMT.format(start)} ${TIME_FMT.format(start)} – ${DATE_FMT.format(end)} ${TIME_FMT.format(end)}`;
}

/** Hard-cap description at 4KB before render; caller decides whether to clamp visually. */
const DESCRIPTION_HARD_CAP = 4096;
/** Toggle threshold: if the raw text is longer than this, offer a Show more/less button. */
const DESCRIPTION_CLAMP_THRESHOLD = 240;

export function EventDetailsPopover({
  event,
  meeting,
  viewerRule = null,
  isOwner = false,
  onToggleAutoJoin,
  anchorRef,
  open,
  onClose,
  onSendBot,
  onOpenPerson,
}: EventDetailsPopoverProps): ReactNode {
  const brand = useBrand();
  const [showAllAttendees, setShowAllAttendees] = useState(false);
  const [descriptionExpanded, setDescriptionExpanded] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [togglingJoin, setTogglingJoin] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  // Component instance is shared across opens (it lives at the view level), so
  // a failure message must not leak onto the next chip the user inspects.
  useEffect(() => {
    setJoinError(null);
    setSendError(null);
  }, [event?.id, event?.start, meeting?.id]);

  const timeLabel = useMemo(() => {
    if (event) return formatEventTime(event.start, event.end, event.isAllDay);
    if (meeting) {
      const endISO = new Date(
        new Date(meeting.startedAt).getTime() + meeting.durationSec * 1000,
      ).toISOString();
      return formatEventTime(meeting.startedAt, endISO, false);
    }
    return "";
  }, [event, meeting]);

  const organizerLabel = useMemo(() => {
    if (event?.organizer?.email) {
      if (event.organizer.self) return "you";
      return event.organizer.displayName?.trim() || event.organizer.email;
    }
    // Meeting-only fallback (source event outside the fetched window).
    if (meeting?.organizerSelf) return "you";
    return meeting?.organizerEmail ?? null;
  }, [event, meeting]);

  const description = useMemo(() => {
    const raw = event?.description?.trim();
    if (!raw) return null;
    if (raw.length > DESCRIPTION_HARD_CAP) {
      return { text: raw.slice(0, DESCRIPTION_HARD_CAP) + "…", truncated: true };
    }
    return { text: raw, truncated: false };
  }, [event]);

  const canToggleDescription = (event?.description?.length ?? 0) > DESCRIPTION_CLAMP_THRESHOLD;

  const isCancelled = meeting?.status === "cancelled";
  // Cancelled is status-derived and needs no rule; will/won't-join badges wait
  // for the viewer's rule (`null` = still loading) instead of guessing.
  const joinBadge = !meeting
    ? null
    : isCancelled
      ? ("cancelled" as const)
      : viewerRule
        ? joinBadgeOf(meeting, viewerRule)
        : null;
  // The record switch is owner-only and needs the rule to compute the flip.
  const showJoinControls =
    meeting?.status === "upcoming" && isOwner && viewerRule !== null && !!onToggleAutoJoin;
  const effectiveJoin = joinBadge === "will_join";
  // Pill shows for cancelled always; for upcoming only when the badge is the
  // viewer's own truth (they own the row — private imports guarantee this, but
  // don't render a rule-derived badge on someone else's meeting).
  const showJoinPill = joinBadge !== null && (isCancelled || (isOwner && viewerRule !== null));

  // The "send bot" action is for events with NO meeting row — once a row exists,
  // the switch (or the meeting itself) is the control surface.
  const canSendBot = !!(event?.meetingUrl && onSendBot && !meeting);
  const joinUrl = event?.meetingUrl ?? meeting?.meetingUrl ?? null;
  // A cancelled meeting gets a pill and nothing else — no actions.
  const canJoin = !!joinUrl && !isCancelled;
  const canOpenExternal = !!event?.htmlLink && !isCancelled;

  const attendees = event?.attendees ?? [];
  const visibleAttendees = showAllAttendees ? attendees : attendees.slice(0, 4);
  const hiddenCount = Math.max(0, attendees.length - visibleAttendees.length);

  const handleSendBot = async (): Promise<void> => {
    if (!event || !onSendBot) return;
    setSendError(null);
    setSending(true);
    try {
      await onSendBot(event);
      onClose();
    } catch (e) {
      setSendError("Failed to send bot");
      toastError("Failed to send the bot", e);
    } finally {
      setSending(false);
    }
  };

  /**
   * Flip the effective record decision. The override we persist is whatever
   * makes the outcome differ from the bare rule — and when the new state
   * AGREES with the rule's own outcome we clear the override (`null`) so the
   * meeting follows the rule again instead of pinning a redundant override.
   */
  const handleToggleJoin = async (): Promise<void> => {
    if (!meeting || !viewerRule || !onToggleAutoJoin || togglingJoin) return;
    const next = overrideForDesired(meeting, viewerRule, !effectiveJoin);
    setJoinError(null);
    setTogglingJoin(true);
    try {
      await onToggleAutoJoin(meeting, next);
    } catch (e) {
      setJoinError("Failed to update");
      toastError("Could not change whether the notetaker joins", e);
    } finally {
      setTogglingJoin(false);
    }
  };

  const openExternal = (url: string): void => {
    // Popup-blocker safe: user-gesture-initiated. `noopener` strips window.opener.
    window.open(url, "_blank", "noopener,noreferrer");
  };

  if (!event && !meeting) return null;

  const title = event?.title ?? meeting?.title ?? "";

  return (
    <Popover anchorRef={anchorRef} open={open} onOpenChange={(next) => !next && onClose()}>
      <PopoverContent aria-label="Event details" className="w-[380px] p-3 sm:p-4">
        {/* Header: title + close */}
        <div className="relative">
          <h3 className="font-display font-semibold text-foreground text-base leading-tight pr-8">
            {title}
          </h3>
          <IconButton onClick={onClose} aria-label="Close" data-autofocus className="absolute -top-1 -right-1">
            <X className="h-4 w-4" />
          </IconButton>
        </div>

        {/* Time */}
        <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
          <Calendar className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{timeLabel}</span>
        </div>

        {/* Join-status pill — the shared joinBadgeOf verdict, calm and static. */}
        {showJoinPill && (
          <div className="mt-2">
            <span
              className={cn(
                // Status chip — house mono micro-label register.
                "inline-flex items-center rounded-full px-2 py-0.5 font-mono text-xs uppercase tracking-widest",
                joinBadge === "will_join" && "bg-accent-soft text-accent-ink",
                joinBadge === "wont_join" && "bg-surface-2 text-muted",
                joinBadge === "cancelled" && "bg-surface-2 text-danger",
              )}
            >
              {joinBadge === "will_join"
                ? "Will join"
                : joinBadge === "wont_join"
                  ? "Won't join"
                  : "Cancelled"}
            </span>
          </div>
        )}

        {/* Organizer */}
        {organizerLabel && (
          <div className="mt-2 text-xs text-muted-foreground">
            Organized by {organizerLabel}
          </div>
        )}

        {/* Attendees */}
        {attendees.length > 0 && (
          <div className="mt-3">
            <div className="flex items-center gap-1.5 font-mono text-xs uppercase tracking-widest text-muted-foreground">
              <Users className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>
                {attendees.length} {attendees.length === 1 ? "guest" : "guests"}
              </span>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {visibleAttendees.map((a) => (
                <AttendeeAvatar
                  key={`${a.email}:${a.self ? "s" : "o"}`}
                  email={a.email}
                  displayName={a.displayName}
                  image={a.image}
                  responseStatus={a.responseStatus}
                  isOrgMember={a.isOrgMember}
                  self={a.self}
                  onClick={
                    onOpenPerson
                      ? (email, ev) => onOpenPerson(email, ev.currentTarget)
                      : undefined
                  }
                />
              ))}
              {hiddenCount > 0 && (
                <button
                  type="button"
                  onClick={() => setShowAllAttendees(true)}
                  className="fx-press inline-flex h-6 items-center rounded-full border border-border bg-surface-2 px-2 text-xs font-medium text-muted-foreground hover:text-foreground hover:border-border-strong"
                >
                  +{hiddenCount} more
                </button>
              )}
            </div>
          </div>
        )}

        {/* Description */}
        {description && (
          <div className="mt-3">
            <div
              className="text-sm leading-relaxed text-foreground whitespace-pre-wrap"
              style={
                canToggleDescription && !descriptionExpanded
                  ? {
                      display: "-webkit-box",
                      WebkitLineClamp: 6,
                      WebkitBoxOrient: "vertical",
                      overflow: "hidden",
                    }
                  : undefined
              }
            >
              {description.text}
            </div>
            {canToggleDescription && (
              <button
                type="button"
                onClick={() => setDescriptionExpanded((v) => !v)}
                className="mt-1 text-xs text-accent-ink hover:underline"
              >
                {descriptionExpanded ? "Show less" : "Show more"}
              </button>
            )}
          </div>
        )}

        {/* Location */}
        {event?.location && (
          <div className="mt-2 flex items-start gap-1.5 text-xs text-muted-foreground">
            <MapPin className="h-3.5 w-3.5 mt-0.5 shrink-0" aria-hidden="true" />
            <span className="break-words">{event.location}</span>
          </div>
        )}

        {/* Footer: record switch (owner-only, upcoming meetings) + actions. One
            shared top border so the two never stack rules. */}
        {(showJoinControls || canOpenExternal || canSendBot || canJoin) && (
          <div className="mt-4 border-t border-border pt-3">
            {showJoinControls && meeting && (
              <div className="flex w-full items-center justify-between gap-3 rounded-md bg-surface-2 px-2.5 py-2">
                <label
                  htmlFor="record-meeting-switch"
                  className="cursor-pointer text-xs font-medium text-foreground/90"
                >
                  Record this meeting
                </label>
                <Switch
                  id="record-meeting-switch"
                  checked={effectiveJoin}
                  onCheckedChange={() => void handleToggleJoin()}
                  disabled={togglingJoin}
                />
              </div>
            )}
            {(canOpenExternal || canSendBot || canJoin) && (
              <div
                className={cn(
                  "flex flex-wrap items-center justify-end gap-2",
                  showJoinControls && "mt-2.5",
                )}
              >
                {canOpenExternal && event && (
                  <IconButton
                    onClick={() => openExternal(event.htmlLink)}
                    aria-label={`Open in ${calendarAppOf(event.htmlLink)}`}
                    title={`Open in ${calendarAppOf(event.htmlLink)}`}
                  >
                    {calendarAppOf(event.htmlLink) === "Outlook" ? (
                      <MicrosoftMark size={14} />
                    ) : (
                      <GoogleMark size={14} />
                    )}
                    <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </IconButton>
                )}
                {canSendBot && (
                  <Button size="sm" type="button" onClick={handleSendBot} loading={sending} loadingLabel="Sending…">
                    Send {brand.name} bot
                  </Button>
                )}
                {canJoin && joinUrl && (
                  <Button variant="primary" size="sm" type="button" onClick={() => openExternal(joinUrl)}>
                    Join Call
                  </Button>
                )}
              </div>
            )}
          </div>
        )}

        {(sendError || joinError) && (
          <div className="mt-2 w-full text-right text-xs text-danger" role="alert">
            {sendError ?? joinError}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
