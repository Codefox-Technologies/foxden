"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Menu, MenuButton, MenuContent, MenuItem } from "@/packages/brand/react/Popover";
import { toastError } from "@/packages/brand/react/Toaster";
import type { RecipientOutcome } from "@/lib/campaigns/results";

export function StepOutcomeActions({ outcomes, make, version }: { outcomes: Array<{ value: RecipientOutcome; label: string }>; make: (outcome: RecipientOutcome, version?: number) => Promise<ActionState>; version?: number }) {
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  return (
    <Menu>
      <MenuButton label={busy ? "Making the segment" : "Make a segment"} aria-disabled={busy || undefined} aria-busy={busy || undefined} />
      <MenuContent>
        {outcomes.map((o) => (
          <MenuItem
            key={o.value}
            onSelect={async () => {
              const ok = await confirm({
                title: `Make a segment: ${o.label}?`,
                message: `A new segment of this email's people under “${o.label}” is made, and opens. Nothing is sent.`,
                confirmLabel: "Make it",
                cancelLabel: "Not now",
              });
              if (!ok) return;
              setBusy(true);
              try {
                const done = await answerOf(make(o.value, version));
                if (done?.error) toastError("No segment was made", done.error);
              } finally {
                setBusy(false);
              }
            }}
          >
            {o.label}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}
