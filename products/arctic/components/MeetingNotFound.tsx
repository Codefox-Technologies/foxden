"use client";
import { Button } from "@brand/react/controls";
import { EmptyState } from "@brand/react/feedback";

/**
 * What a `/m/<unknown id>` address shows, in place of quietly falling through to
 * the Schedule: the meeting may have been deleted, was never shared with this
 * person, or the link was cut short. Says which, and leads back.
 */
export function MeetingNotFound({ onBack }: { onBack: () => void }) {
  return (
    <div className="px-4 pt-6 sm:px-6" role="status">
      <EmptyState
        moment="notFound"
        title="Meeting not found"
        hint="It may have been deleted, it may not be shared with you, or the link may be cut short."
        action={
          <Button size="sm" onClick={onBack}>
            Back to the Schedule
          </Button>
        }
      />
    </div>
  );
}
