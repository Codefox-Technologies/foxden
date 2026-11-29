"use client";

import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { Popover, PopoverContent } from "@brand/react/Popover";
import { Button } from "@brand/react/controls";
import { AttendeeAvatar } from "@/components/ui/AttendeeAvatar";
import { api } from "@/lib/api";
import { formatRelativeTime } from "@codefox/shared/format";
import type { PersonDetail } from "@/lib/search";

/**
 * Anchored details card for a person (attendee). Wraps the shared `Popover`
 * primitive with a rollup card: avatar + name + email, meeting count + last
 * seen, top topics, recent meetings, and a "See all meetings" action that
 * filters the app's meeting list to this person.
 *
 * PII discipline (inherited from T5): the email only ever renders into the DOM
 * as text or in a native `title` attribute — never logged, never sent anywhere
 * except the intentional `GET /api/people/[email]` fetch this card makes.
 */

export interface PersonPopoverProps {
  /** Email of the person to render; `null` closes the popover. */
  email: string | null;
  anchorRef: RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  /** Called when "See all meetings" is clicked. Closes the popover afterward. */
  onFilterByPerson: (email: string) => void;
  /** Called when a recent-meetings row is clicked. Closes the popover afterward. */
  onOpenMeeting?: (meetingId: string) => void;
}

/** "just now" / "5m ago" / "2h ago" / "3d ago", then a short date past a week. */
const relTime = (at: string | Date) => formatRelativeTime(at, { style: "narrow", dateAfterDays: 7 });

export function PersonPopover({
  email,
  anchorRef,
  open,
  onClose,
  onFilterByPerson,
  onOpenMeeting,
}: PersonPopoverProps): ReactNode {
  const [detail, setDetail] = useState<PersonDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !email) {
      // Clear stale state so a re-open on a different email doesn't flash.
      setDetail(null);
      setError(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    setLoading(true);
    setError(null);
    setDetail(null);

    api
      .personDetail(email, { signal: controller.signal })
      .then((d) => {
        if (cancelled) return;
        setDetail(d);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        // Aborted fetch on unmount / email change — silent.
        if (
          err instanceof DOMException &&
          (err.name === "AbortError" || err.name === "AbortError".toString())
        ) {
          return;
        }
        setError("Failed to load");
      })
      .finally(() => {
        if (cancelled) return;
        setLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [open, email]);

  // Defensive: Popover already renders nothing when `open` is false, but a
  // consumer might pass `open` true with a null email — nothing to render.
  if (!open) return null;

  return (
    <Popover anchorRef={anchorRef} open={open} onOpenChange={(next) => !next && onClose()}>
      <PopoverContent aria-label="Person details" className="w-[380px] p-3 sm:p-4">
        {loading && !detail ? (
          <div className="flex items-center gap-3 py-4">
            <div className="h-6 w-6 rounded-full bg-surface-2 animate-pulse" />
            <div className="text-sm text-muted-foreground">Loading…</div>
          </div>
        ) : error ? (
          <div className="text-sm text-danger" role="alert">
            {error}
          </div>
        ) : !detail ? (
          <div className="text-sm text-muted-foreground">
            No data yet. This person hasn&rsquo;t been in any indexed meeting.
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {/* Header row */}
            <div className="flex items-center gap-3">
              <AttendeeAvatar
                email={detail.email}
                displayName={detail.displayName}
                image={detail.image}
                isOrgMember={detail.isOrgMember}
                size={28}
              />
              <div className="min-w-0 flex-1">
                <div className="truncate font-display text-base font-semibold text-foreground">
                  {detail.displayName ?? detail.email}
                </div>
                <div className="truncate text-xs text-muted-foreground">
                  {detail.email} {detail.isOrgMember ? "· In org" : "· External"}
                </div>
              </div>
            </div>

            {/* Meta row */}
            <div className="text-xs text-muted-foreground">
              {detail.meetingCount}{" "}
              {detail.meetingCount === 1 ? "meeting" : "meetings"}
              {detail.lastSeenAt && ` · last seen ${relTime(detail.lastSeenAt)}`}
            </div>

            {/* Topics */}
            {detail.topics.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {detail.topics.slice(0, 5).map((t) => (
                  <span
                    key={t}
                    className="rounded-full border border-border bg-surface-2 px-2 py-0.5 text-xs text-muted-foreground"
                  >
                    {t}
                  </span>
                ))}
              </div>
            )}

            {/* Recent meetings */}
            {detail.recentMeetings.length > 0 && (
              <div className="flex flex-col gap-1 border-t border-border pt-3">
                <div className="font-mono text-xs uppercase tracking-widest text-muted-foreground">
                  Recent
                </div>
                {detail.recentMeetings.slice(0, 5).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      onOpenMeeting?.(m.id);
                      onClose();
                    }}
                    className="fx-press flex items-center justify-between rounded px-2 py-1.5 text-left text-sm hover:bg-surface-2 focus:outline-none focus:ring-2 focus:ring-focus-ring"
                  >
                    <span className="truncate text-foreground">{m.title}</span>
                    <span className="ml-2 shrink-0 text-xs text-muted-foreground">
                      {relTime(m.startedAt)}
                    </span>
                  </button>
                ))}
              </div>
            )}

            {/* Action row */}
            <div className="flex items-center justify-end gap-2 border-t border-border pt-3">
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  onFilterByPerson(detail.email);
                  onClose();
                }}
              >
                See all meetings
              </Button>
            </div>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
