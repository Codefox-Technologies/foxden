"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Lock, Mic, MicOff, Square } from "lucide-react";
import { Button } from "@brand/react/controls";
import { Alert } from "@brand/react/Notice";
import { isGuestPage } from "@/lib/guest-pages";
import { dismissSecretCaptureProblem, setSecretCaptureMic, stopSecretCapture, useSecretCapture } from "@/lib/secret/capture";
import { formatClock } from "@/lib/utils";

/** The capture lives in the page, not in a screen, so this shows everywhere. */
export function SecretCaptureBar() {
  const c = useSecretCapture();
  const pathname = usePathname() ?? "/";
  if (c.phase === "idle" && !c.problem) return null;
  if (c.phase === "idle" && isGuestPage(pathname)) return null;

  return (
    // Above the tab capture bar's spot, so both can show at once.
    <div className="pointer-events-none fixed inset-x-0 bottom-20 z-40 flex justify-center px-4">
      {c.phase === "idle" ? (
        <Alert size="sm" tone="warning" className="pointer-events-auto max-w-md bg-surface shadow-lg" onDismiss={dismissSecretCaptureProblem}>
          {c.problem}
        </Alert>
      ) : (
        <section
          aria-label="Transcribing a encrypted meeting"
          className="pointer-events-auto flex max-w-full flex-wrap items-center gap-2 rounded-lg border border-border bg-surface py-2 pl-4 pr-2 text-sm text-foreground shadow-lg"
        >
          <Lock className="h-4 w-4" aria-hidden="true" />
          <span role="status">
            {c.phase === "loading" ? (
              <>Loading model{c.modelProgress != null ? ` ${Math.round(c.modelProgress * 100)}%` : ""}</>
            ) : c.phase === "finishing" ? (
              "Sealing the last words"
            ) : (
              <>Encrypted, live</>
            )}
            {c.behind && <span className="text-muted-foreground"> (saving when the server can be reached)</span>}
          </span>
          {c.phase === "live" && <span className="tabular-nums text-muted-foreground">{formatClock(c.elapsedSec)}</span>}
          {c.meetingId && (
            <Button asChild size="sm" variant="ghost">
              <Link href={`/encrypted?m=${c.meetingId}`}>Open</Link>
            </Button>
          )}
          {c.phase === "live" && c.hasMic && (
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={c.micOn}
              title="Muting yourself in the meeting does not mute you here"
              onClick={() => setSecretCaptureMic(!c.micOn)}
            >
              {c.micOn ? <Mic aria-hidden="true" /> : <MicOff aria-hidden="true" />} {c.micOn ? "Mic on" : "Mic off"}
            </Button>
          )}
          {c.phase !== "finishing" && (
            <Button size="sm" variant="danger" onClick={stopSecretCapture}>
              <Square aria-hidden="true" /> Stop
            </Button>
          )}
          {c.problem && <span className="basis-full text-xs text-danger">{c.problem}</span>}
        </section>
      )}
    </div>
  );
}
