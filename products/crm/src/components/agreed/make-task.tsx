"use client";

import { useTransition } from "react";
import { Button } from "@brand/react/controls";
import { toast } from "@brand/react/toast-store";
import { useToastError } from "@/components/toasts";
import { taskFromMeetingItemAction } from "@/app/(crm)/task-actions";
import type { AgreedOn } from "@/modules/meetings/agreed";

/** The server reads the item again, so the page sends only which one. */
export function MakeTaskButton({ on, meetingId, itemKey, label, hint, done, failed }: {
  on: AgreedOn; meetingId: string; itemKey: string; label: string; hint: string; done: string; failed: string;
}) {
  const [pending, start] = useTransition();
  const fail = useToastError();
  return (
    <Button
      size="xs"
      loading={pending}
      disabled={pending}
      aria-label={hint}
      onClick={() =>
        start(async () => {
          try {
            const result = await taskFromMeetingItemAction(on, meetingId, itemKey);
            if (result.error) fail(failed, new Error(result.error));
            else toast(done, { tone: "success" });
          } catch (error) {
            fail(failed, error);
          }
        })
      }
    >
      {label}
    </Button>
  );
}
