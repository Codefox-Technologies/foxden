"use client";
import { buttonClass } from "@brand/react/controls";
import { withBasePath } from "@codefox/shared/http/base-path";

/** A link to a meeting that opens it in place on a plain click and stays a real link for a new tab. */
export function OpenLink({ meetingId, label, onOpen }: { meetingId: string; label: string; onOpen: (meetingId: string) => void }) {
  return (
    <a
      href={withBasePath(`/?meeting=${encodeURIComponent(meetingId)}`)}
      className={buttonClass({ variant: "ghost", size: "sm" })}
      aria-label={label}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        onOpen(meetingId);
      }}
    >
      Open
    </a>
  );
}
