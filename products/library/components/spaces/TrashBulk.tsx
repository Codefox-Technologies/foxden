"use client";

import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { useBulkSelect } from "@/packages/brand/react/Selection";
import { toast } from "@/packages/brand/react/toast-store";
import { restorePagesAction, trashPagesAction } from "@/app/(app)/actions";
import { orToast } from "@/components/settings/saved";
import { BulkScope } from "@/components/bulk/Bulk";

const pages = (n: number) => (n === 1 ? "1 page" : `${n} pages`);

/**
 * The trash's pick (den canon v9, 7.5): Restore, for every trashed page ticked, as each row's Restore does for one.
 * Its toast offers Undo, which sends them back to the trash. Without `on` (a person who only reads the space) it is
 * the plain card.
 */
export function TrashBulk({ on, pages: rows, className, children }: { on: boolean; pages: Array<{ id: string; title: string }>; className?: string; children: ReactNode }) {
  return on ? <Picking pages={rows} className={className}>{children}</Picking> : <div className={className}>{children}</div>;
}

function Picking({ pages: rows, className, children }: { pages: Array<{ id: string; title: string }>; className?: string; children: ReactNode }) {
  const router = useRouter();
  const selection = useBulkSelect(rows.map((p) => p.id));
  const restore = async () => {
    const done = await restorePagesAction([...selection.picked]);
    if (!done.done?.length) throw new Error(done.error ?? "Could not restore the pages.");
    const ids = done.done;
    const one = ids.length === 1 ? rows.find((p) => p.id === ids[0])?.title : undefined;
    selection.clear();
    router.refresh();
    toast(one ? `${one} is back.` : `${pages(ids.length)} are back.`, {
      tone: "success",
      description: [done.failed ? `${pages(done.failed)} could not be restored: ${done.error}` : "", done.notice ?? ""].filter(Boolean).join(" ") || undefined,
      duration: 8000,
      action: { label: "Undo", onClick: () =>
          void orToast("Could not undo it.", async () => {
            const back = await trashPagesAction(ids);
            if (back.error) toast(back.error, { tone: "danger" });
            router.refresh();
          }),
      },
    });
  };
  return (
    <BulkScope bar={false} className={className} selection={selection} label="Picked trashed pages" actions={[{ label: "Restore", onAction: restore }]}>
      {children}
    </BulkScope>
  );
}
