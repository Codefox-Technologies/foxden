"use client";

import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { useBulkSelect } from "@/packages/brand/react/Selection";
import { toast } from "@/packages/brand/react/toast-store";
import { pinSpacesAction } from "@/app/(app)/spaces/actions";
import { BulkScope } from "@/components/bulk/Bulk";
import { orToast } from "@/components/settings/saved";

/**
 * A list of spaces' pick (den canon v9, 7.5): Pin and Unpin, as each row's menu does one (SpaceRowMenu).
 * Pressing the other is the undo, as it is for one, so the toast offers it too. Only what would change counts.
 */
export function SpacesBulk({ spaces, words, children }: {
  /** The spaces on screen, by id and name, and whether each is pinned. */
  spaces: Array<{ id: string; name: string; pinned: boolean }>;
  /** The type's plural in a sentence ("client spaces"). */
  words: { one: string; many: string };
  children: ReactNode;
}) {
  const router = useRouter();
  const selection = useBulkSelect(spaces.map((s) => s.id));
  const picked = spaces.filter((s) => selection.has(s.id));
  const count = (n: number) => `${n} ${n === 1 ? words.one : words.many}`;
  const pin = (on: boolean) => async () => {
    const ids = picked.filter((s) => s.pinned !== on).map((s) => s.id);
    const done = await pinSpacesAction(ids, on);
    if (!done.done?.length) throw new Error(done.error ?? "Could not change the pins.");
    const changed = done.done;
    selection.clear();
    router.refresh();
    toast(on ? `${count(changed.length)} pinned to your sidebar.` : `${count(changed.length)} unpinned from your sidebar.`, {
      tone: "success",
      description: done.failed ? `${count(done.failed)} could not be: ${done.error}` : undefined,
      action: {
        label: "Undo",
        onClick: () =>
          void orToast("Could not undo it.", async () => {
            const back = await pinSpacesAction(changed, !on);
            router.refresh();
            if (!back.done?.length) throw new Error(back.error ?? "Could not change the pins.");
          }),
      },
    });
  };
  return (
    <BulkScope
      bar={false}
      selection={selection}
      label="Picked spaces"
      actions={[
        { label: "Pin", disabled: !picked.some((s) => !s.pinned), onAction: pin(true) },
        { label: "Unpin", disabled: !picked.some((s) => s.pinned), onAction: pin(false) },
      ]}
    >
      {children}
    </BulkScope>
  );
}
