"use client";
import { useState } from "react";
import { withBasePath } from "@codefox/shared/http/base-path";
import { Button } from "@brand/react/controls";
import { Alert } from "@brand/react/Notice";
import { toastError } from "@brand/react/Toaster";

/** The one button on a cancel link's page. A press, never the page load, is what cancels. */
export function CancelBooking({ token, hostName }: { token: string; hostName: string }) {
  const [state, setState] = useState<"idle" | "sending" | "done" | "untold">("idle");
  const [error, setError] = useState<string | null>(null);

  const cancel = async () => {
    setState("sending");
    setError(null);
    try {
      const res = await fetch(withBasePath(`/api/b/cancel/${token}`), { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { error?: string; calendarUpdated?: boolean };
      if (res.ok) return setState(data.calendarUpdated === false ? "untold" : "done");
      setError(data.error ?? "The booking could not be cancelled. Try again.");
      toastError("The booking was not cancelled", data.error ?? res.statusText);
    } catch (e) {
      setError("The booking could not be cancelled. Check your connection and try again.");
      toastError("The booking was not cancelled", e);
    }
    setState("idle");
  };

  if (state === "untold") {
    return (
      <Alert tone="warning" title="Booking cancelled, but nobody has been told" live="assertive">
        {hostName}&apos;s calendar is no longer connected here, so the meeting could not be removed from it. Let them know yourself.
      </Alert>
    );
  }
  if (state === "done") {
    return (
      <Alert tone="success" title="Booking cancelled" live="assertive">
        The meeting has been taken out of the calendar, and the other side has been told.
      </Alert>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {error && (
        <Alert tone="danger" live="assertive">
          {error}
        </Alert>
      )}
      <div>
        <Button variant="danger" onClick={cancel} loading={state === "sending"} loadingLabel="Cancelling…">
          Cancel this booking
        </Button>
      </div>
    </div>
  );
}
