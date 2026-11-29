"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { buttonClass } from "@/packages/brand/react/controls";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { tendNowAction } from "./brain-actions";

/**
 * "Tend this space now" on the gardener's line (H9), an admin's: one run outside the schedule, at most one an hour.
 * Within that hour it is disabled with when it can be asked (`wait`), rather than refused after the press.
 */
export function TendNowButton({ spaceId, wait = null }: { spaceId: string; wait?: string | null }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <>
    <button
      type="button"
      className={buttonClass({ variant: "secondary", size: "sm" })}
      disabled={pending || !!wait}
      aria-busy={pending}
      onClick={() =>
        start(async () => {
          try {
            const result = await tendNowAction(spaceId);
            if (result.error) throw new Error(result.error);
            if (result.notice) toast(result.notice);
            router.refresh();
          } catch (error) {
            toastError("The space was not tended", error);
          }
        })
      }
    >
      {pending ? "Asking..." : "Tend this space now"}
    </button>
    {wait && <span className="fx-hint"> {wait}</span>}
    </>
  );
}
