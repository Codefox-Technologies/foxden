"use client";
import { useState } from "react";
import { Square } from "lucide-react";
import { Button } from "@brand/react/controls";
import { Alert } from "@brand/react/Notice";
import { toastError } from "@brand/react/Toaster";
import { api } from "@/lib/api";
import { useTabCapture } from "@/lib/tab-capture/capture";
import { isActive, type Meeting } from "@/lib/types";

export function TabMeetingBanner({
  meeting,
  isOwner,
  ownerName,
}: {
  meeting: Meeting;
  /** Only the person who started it hears it, so only they may stop it. */
  isOwner: boolean;
  ownerName?: string | null;
}) {
  const [stopping, setStopping] = useState(false);
  const capture = useTabCapture();

  if (isActive(meeting.status)) {
    // Being listened to from this page: TabCaptureBar has the controls.
    if (capture.meetingId === meeting.id) return null;
    const stop = async () => {
      setStopping(true);
      try {
        // The listening page stops at its next word or heartbeat.
        await api.stopBot(meeting.id);
      } catch (e) {
        toastError("Couldn't stop transcribing", e);
      } finally {
        setStopping(false);
      }
    };
    return (
      <div className="shrink-0 px-4 pt-3 sm:px-7">
        <Alert
          size="sm"
          tone="plain"
          live="off"
          role="note"
          icon={<span className="fx-sync-live" />}
          action={
            isOwner && (
              <Button size="sm" variant="danger" onClick={() => void stop()} loading={stopping} loadingLabel="Stopping…">
                <Square aria-hidden="true" /> Stop
              </Button>
            )
          }
        >
          {isOwner
            ? "Transcribing your meeting tab. Keep the tab that started it open."
            : ownerName
              ? `Being transcribed from ${ownerName}'s browser tab`
              : "Being transcribed from the browser tab of the person who started it"}
        </Alert>
      </div>
    );
  }

  if (meeting.status === "failed") {
    return (
      <div className="shrink-0 px-4 pt-3 sm:px-7">
        <Alert size="sm" tone="danger" title="Nothing was transcribed">
          {meeting.failureReason?.trim() || "Nothing was heard."}
        </Alert>
      </div>
    );
  }

  if (meeting.tabCapture?.endedBy === "lost") {
    return (
      <p className="shrink-0 px-4 pt-3 text-xs text-muted-foreground sm:px-7">
        Contact with the browser was lost, so this ended early. What was heard is saved.
      </p>
    );
  }
  return null;
}
