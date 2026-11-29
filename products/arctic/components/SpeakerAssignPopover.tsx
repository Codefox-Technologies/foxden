"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { X } from "lucide-react";
import type { InvitedAttendee } from "@/lib/types";
import { Popover, PopoverContent } from "@brand/react/Popover";
import { AttendeeAvatar } from "@/components/ui/AttendeeAvatar";
import { cn } from "@/lib/utils";

export interface SpeakerAssignPopoverProps {
  /** The raw speaker label from the transcript segment. */
  rawLabel: string;
  /** Meeting's invited attendees. Empty on legacy meetings. */
  attendees: InvitedAttendee[];
  /** Current display name for this raw label (i.e. speakerNames[rawLabel] ?? rawLabel). */
  currentDisplayName: string;
  anchorRef: RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  /** Assign a display name. Empty string clears the mapping (falls back to the raw label). */
  onAssign: (displayName: string) => void;
}

/**
 * Click a speaker label in the transcript → this popover offers:
 *   1. One click on any invited attendee → the raw label maps to that attendee's name
 *   2. A free-text input for someone not in the invite list (guest, mis-invited, etc.)
 *   3. "Reset to raw label" — clears the mapping
 *
 * Persistence is via the parent's `onAssign` handler, which writes back to
 * `meeting.speakerNames`. The popover itself owns no persistent state.
 */
export function SpeakerAssignPopover({
  rawLabel,
  attendees,
  currentDisplayName,
  anchorRef,
  open,
  onClose,
  onAssign,
}: SpeakerAssignPopoverProps) {
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) setDraft("");
  }, [open, rawLabel]);

  const hasMapping = currentDisplayName !== rawLabel;
  const currentLower = currentDisplayName.trim().toLowerCase();

  const submitDraft = () => {
    const name = draft.trim();
    if (!name) return;
    onAssign(name);
    onClose();
  };

  return (
    <Popover anchorRef={anchorRef} open={open} onOpenChange={(next) => !next && onClose()}>
      <PopoverContent aria-label="Assign speaker" className="w-full sm:w-[320px]">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="font-display text-sm font-semibold text-foreground">
              Who was speaking?
            </div>
            <div className="mt-0.5 truncate text-xs text-muted-foreground">
              Raw label{" "}
              <span className="font-mono text-muted-foreground">{rawLabel}</span>
              {hasMapping && (
                <>
                  {" · currently "}
                  <span className="text-foreground">{currentDisplayName}</span>
                </>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            data-autofocus
            className="fx-press rounded p-1 text-muted-foreground hover:bg-surface-2 hover:text-foreground focus:outline-none focus:ring-2 focus:ring-focus-ring"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {attendees.length > 0 && (
          <div className="mt-3">
            <div className="font-mono text-xs uppercase tracking-widest text-muted-foreground">
              Invited to this meeting
            </div>
            <ul className="mt-1.5 max-h-[240px] space-y-0.5 overflow-y-auto overscroll-contain pr-0.5">
              {attendees.map((a) => {
                const name = a.displayName ?? a.email;
                const isCurrent = name.trim().toLowerCase() === currentLower;
                return (
                  <li key={a.email}>
                    <button
                      type="button"
                      onClick={() => {
                        onAssign(name);
                        onClose();
                      }}
                      className={cn(
                        "fx-press flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-xs focus:outline-none focus:ring-2 focus:ring-focus-ring",
                        isCurrent
                          ? "bg-accent-soft text-accent-ink"
                          : "text-foreground hover:bg-surface-2",
                      )}
                      aria-label={`Assign ${name}`}
                    >
                      <AttendeeAvatar
                        email={a.email}
                        displayName={a.displayName}
                        image={a.image}
                        responseStatus={a.responseStatus}
                        isOrgMember={a.isOrgMember}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{name}</span>
                        {a.displayName && (
                          <span className="block truncate text-xs text-muted-foreground">
                            {a.email}
                          </span>
                        )}
                      </span>
                      {isCurrent && (
                        <span className="shrink-0 text-xs text-accent-ink">Current</span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        <div className="mt-3">
          <div className="font-mono text-xs uppercase tracking-widest text-muted-foreground">
            {attendees.length > 0 ? "Or type a custom name" : "Type a name"}
          </div>
          <div className="mt-1.5 flex items-center gap-1.5">
            <input
              ref={inputRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                // preventDefault matters: submitDraft closes the popover, which
                // restores focus to the anchor — and the anchor is a <button>, so
                // the trailing half of this very Enter press activated it and
                // reopened the popover on the spot. Assigning with Enter looked
                // like it had done nothing. Mouse paths (Save, an attendee row)
                // never hit it, which is why it survived: the popover closed
                // everywhere except the one route a keyboard user takes.
                if (e.key === "Enter") {
                  e.preventDefault();
                  submitDraft();
                }
              }}
              placeholder="e.g. Sarah Kim"
              className="h-7 flex-1 rounded border border-border bg-surface-2 px-2 text-xs text-foreground outline-none focus:border-border-strong focus:ring-2 focus:ring-focus-ring"
              aria-label="Custom speaker name"
            />
            <button
              type="button"
              onClick={submitDraft}
              disabled={!draft.trim()}
              className="fx-press rounded bg-accent px-2 py-1 text-xs font-medium text-accent-foreground hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-40"
            >
              Save
            </button>
          </div>
        </div>

        {hasMapping && (
          <div className="mt-3 flex justify-end border-t border-border pt-2">
            <button
              type="button"
              onClick={() => {
                onAssign("");
                onClose();
              }}
              className="text-xs text-muted-foreground hover:text-danger focus:outline-none focus:underline"
            >
              Reset to raw label
            </button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
