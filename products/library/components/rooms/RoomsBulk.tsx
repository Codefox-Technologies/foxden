"use client";

import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { useBulkSelect } from "@/packages/brand/react/Selection";
import { toast, toastError } from "@/packages/brand/react/toast-store";
import { deleteRoomsAction, restoreRoomsAction } from "@/app/(app)/rooms/[id]/settings/delete-actions";
import { BulkScope } from "@/components/bulk/Bulk";
import { caught } from "./failed";

const rooms = (n: number) => (n === 1 ? "1 room" : `${n} rooms`);

/**
 * The Rooms list's pick (den canon v9, 7.5): the rooms this person may delete (their own, and their spaces' as a
 * manager), with Delete as the bar's one action. As Delete room does for one (DeleteRoom.tsx), it asks first, naming
 * what stops and what stays, and the toast after it offers Undo for the whole batch.
 */
export function RoomsBulk({ deletable, className, children }: {
  /** The rooms on screen this person may delete, by id and name. */
  deletable: Array<{ id: string; name: string }>;
  className?: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const selection = useBulkSelect(deletable.map((r) => r.id));
  const n = selection.count;
  const only = n === 1 ? deletable.find((r) => selection.has(r.id))?.name : undefined;
  return (
    <BulkScope
      bar={false}
      className={className}
      selection={selection}
      label="Picked rooms"
      actions={[
        {
          label: "Delete",
          destructive: true,
          confirm: {
            title: only ? `Delete ${only}?` : `Delete ${rooms(n)}?`,
            message: `Every link to ${n === 1 ? "it" : "them"} stops opening. Their visits and history stay, and you can undo it straight after.`,
            confirmLabel: n === 1 ? "Delete room" : `Delete ${rooms(n)}`,
            tone: "danger",
          },
          onAction: async () => {
            // A refusal or a throw goes up to BulkScope, which says it in a toast and in the bar's own line.
            const done = await deleteRoomsAction([...selection.picked]);
            if (!done.done?.length) throw new Error(done.error ?? "The rooms were not deleted.");
            const ids = done.done;
            selection.clear();
            router.refresh();
            toast(ids.length === 1 && only ? `${only} is deleted.` : `${rooms(ids.length)} deleted.`, {
              description: done.failed ? `${rooms(done.failed)} could not be: ${done.error}` : "Their links answer as unknown ones.",
              duration: 8000,
              action: {
                label: "Undo",
                onClick: () =>
                  void caught("Could not undo it", restoreRoomsAction(ids)).then((r) => {
                    if (r?.error) toastError("Could not undo it", new Error(r.error));
                    router.refresh();
                  }),
              },
            });
          },
        },
      ]}
    >
      {children}
    </BulkScope>
  );
}
