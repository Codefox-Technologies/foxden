"use client";
import { usePathname, useRouter } from "next/navigation";
import { Mic, MicOff, Square } from "lucide-react";
import { Button } from "@brand/react/controls";
import { Alert } from "@brand/react/Notice";
import { isGuestPage } from "@/lib/guest-pages";
import { dismissTabCaptureProblem, setTabCaptureMic, stopTabCapture, useTabCapture } from "@/lib/tab-capture/capture";
import { formatClock } from "@/lib/utils";

/** The capture lives in the page, not in a screen, so this shows everywhere. */
export function TabCaptureBar() {
  const c = useTabCapture();
  const router = useRouter();
  const pathname = usePathname() ?? "/";
  if (c.phase === "idle" && !c.problem) return null;
  // A guest's page shows nothing of the install, but a running capture always has its Stop.
  if (c.phase === "idle" && isGuestPage(pathname)) return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-40 flex justify-center px-4">
      {c.phase === "idle" ? (
        <Alert size="sm" tone="warning" className="pointer-events-auto max-w-md bg-surface shadow-lg" onDismiss={dismissTabCaptureProblem}>
          {c.problem}
        </Alert>
      ) : (
        <section
          aria-label="Transcribing a meeting tab"
          className="pointer-events-auto flex max-w-full flex-wrap items-center gap-2 rounded-lg border border-border bg-surface py-2 pl-4 pr-2 text-sm text-foreground shadow-lg"
        >
          <span className="fx-sync-live" aria-hidden="true" />
          <span role="status">
            {c.phase === "finishing" ? "Saving the last words" : "Transcribing tab"}
            {c.behind && <span className="text-muted-foreground"> (catching up, keep this page open)</span>}
          </span>
          <span className="tabular-nums text-muted-foreground">{formatClock(c.elapsedSec)}</span>
          <Button size="sm" variant="ghost" onClick={() => router.push(`/?meeting=${c.meetingId}`)}>
            Open
          </Button>
          {c.phase === "live" && c.hasMic && (
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={c.micOn}
              title="Muting yourself in the meeting does not mute you here"
              onClick={() => setTabCaptureMic(!c.micOn)}
            >
              {c.micOn ? <Mic aria-hidden="true" /> : <MicOff aria-hidden="true" />} {c.micOn ? "Mic on" : "Mic off"}
            </Button>
          )}
          {c.phase === "live" && (
            <Button size="sm" variant="danger" onClick={stopTabCapture}>
              <Square aria-hidden="true" /> Stop
            </Button>
          )}
        </section>
      )}
    </div>
  );
}
