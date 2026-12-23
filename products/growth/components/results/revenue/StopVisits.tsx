"use client";

import { Icon } from "@/packages/brand/react/icons";
import { RowActions } from "@/packages/brand/react/RowActions";

/** For a person's own request: never held, and theirs to undo. */
export function StopVisits({ stop }: { stop: () => Promise<{ error?: string }> }) {
  return (
    <RowActions
      label="Actions for their touches"
      actions={[
        {
          label: "Stop connecting their visits",
          icon: <Icon name="eye-off" />,
          tone: "danger",
          confirm: {
            title: "Stop connecting their visits to them?",
            message: "Record this when they asked for it. Their remembered browsers, those visits and every touch of theirs are deleted, and no later visit is connected to them. Only they can undo it, from their preferences page.",
            confirmLabel: "Stop connecting",
          },
          run: stop,
          done: "Their visits are no longer connected",
        },
      ]}
    />
  );
}
