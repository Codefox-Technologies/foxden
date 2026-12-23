"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf, PressButton } from "@/components/shell/answers";
import { toast } from "@/packages/brand/react/Toaster";

/** Count the visits on a site's addresses (a manager's, `add_tracked_site`): one press, nothing else to paste. */
export function CountVisits({ label, count }: { label: string; count: () => Promise<ActionState> }) {
  return (
    <PressButton
      variant="secondary"
      onPress={async () => {
        const done = await answerOf(count());
        if (done.error) toast(done.error, { tone: "danger" });
        else toast(done.notice ?? "Counting", { tone: "success" });
      }}
    >
      {label}
    </PressButton>
  );
}
