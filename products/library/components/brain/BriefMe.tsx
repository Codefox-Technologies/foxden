"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { buttonClass } from "@/packages/brand/react/controls";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { briefMeAction, refreshOverviewAction } from "./brief-actions";

/** A client space's "Brief me" (B4), its editors': the brain writes the space's briefing now, and its page opens. */
export function BriefMeButton({ spaceId }: { spaceId: string }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <button
      type="button"
      className={buttonClass({ variant: "secondary" })}
      disabled={pending}
      aria-busy={pending}
      onClick={() =>
        start(async () => {
          try {
            const result = await briefMeAction(spaceId);
            if (result.error) throw new Error(result.error);
            if (result.notice) toast(result.notice);
            if (result.href) router.push(result.href);
            router.refresh();
          } catch (error) {
            toastError("No briefing was made", error);
          }
        })
      }
    >
      {pending ? "Briefing..." : "Brief me"}
    </button>
  );
}

/** An overview page's Refresh (H6), for its space's editors: queued, never waited on; the page updates when the run is done. */
export function OverviewRefreshButton({ spaceId }: { spaceId: string }) {
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      className={buttonClass({ variant: "secondary", size: "sm" })}
      disabled={pending}
      aria-busy={pending}
      onClick={() =>
        start(async () => {
          try {
            const result = await refreshOverviewAction(spaceId);
            if (result.error) throw new Error(result.error);
            if (result.notice) toast(result.notice);
          } catch (error) {
            toastError("The overview was not refreshed", error);
          }
        })
      }
    >
      {pending ? "Asking..." : "Refresh"}
    </button>
  );
}
