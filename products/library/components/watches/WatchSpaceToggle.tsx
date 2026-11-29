"use client";

import { useTransition } from "react";
import { buttonClass } from "@/packages/brand/react/controls";
import { Tooltip } from "@/packages/brand/react/Popover";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { setSpaceWatchAction } from "@/app/(app)/settings/notification-actions";
import { WatchIcon } from "./icons";

/** The space header's Watch, by name ("Watch", then "Watching"), pressed while watching. The server action re-checks the person's right to read the space. */
export function WatchSpaceToggle({ spaceId, on }: { spaceId: string; on: boolean }) {
  const [pending, start] = useTransition();
  return (
    <Tooltip content={on ? "Watching every page here" : "Watch this space"}>
      <button
        type="button"
        className={buttonClass({ className: "lib-watch-space" })}
        aria-label="Watch this space"
        aria-pressed={on}
        disabled={pending}
        onClick={() =>
          start(async () => {
            try {
              const result = await setSpaceWatchAction(spaceId, !on);
              if (result.error) toastError(on ? "Could not stop watching the space" : "Could not watch the space", new Error(result.error));
              else if (result.notice) toast(result.notice);
            } catch (error) {
              toastError(on ? "Could not stop watching the space" : "Could not watch the space", error);
            }
          })
        }
      >
        <WatchIcon on={on} />
        {/* Named, as every control in a space's head is (owner); a phone keeps the bell, named by its label. */}
        <span className="lib-wide-label">{on ? "Watching" : "Watch"}</span>
      </button>
    </Tooltip>
  );
}
