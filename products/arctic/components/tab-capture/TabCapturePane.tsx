"use client";
import { useSyncExternalStore } from "react";
import { Switch } from "@brand/react/Choice";
import { Alert } from "@brand/react/Notice";
import { tabCaptureSupported } from "@/lib/tab-capture/capture";

const never = () => () => {};

/** Assumed so until the page has loaded. */
export const useTabCaptureSupported = () => useSyncExternalStore(never, tabCaptureSupported, () => true);

export function TabCapturePane({ mic, onMicChange }: { mic: boolean; onMicChange: (on: boolean) => void }) {
  const supported = useTabCaptureSupported();
  if (!supported) {
    return (
      <Alert size="sm" tone="warning" live="off">
        This needs Chrome or Edge on a computer. Open this page there, or send the notetaker instead.
      </Alert>
    );
  }
  return (
    <>
      <p className="text-sm leading-relaxed text-muted">
        No bot joins. Open the meeting in another tab of this browser, then choose that tab and leave &ldquo;Also share tab
        audio&rdquo; on. The sound is transcribed and only the words are kept.
      </p>
      <Switch
        className="mt-4"
        checked={mic}
        onChange={(e) => onMicChange(e.target.checked)}
        label="Include my microphone"
        description="Muting yourself in the meeting does not mute you here. Headphones work best."
      />
      <p className="mt-4 text-xs leading-relaxed text-muted-foreground">
        Nobody in the meeting sees a notetaker, so tell them you are transcribing. Keep this tab open until you stop.
      </p>
    </>
  );
}
