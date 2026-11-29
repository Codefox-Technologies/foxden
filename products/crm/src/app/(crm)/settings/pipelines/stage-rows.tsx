"use client";

import { useOptimistic, useTransition, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { GripVertical } from "lucide-react";
import { IconButton } from "@brand/react/controls";
import { toast, toastError } from "@brand/react/toast-store";
import type { Hue } from "@/common/tones";
import { useSortable } from "@/components/sortable";
import { Td } from "@/components/ui";
import { anchorBefore } from "@/lib/reorder";
import { moveStageAfterAction } from "../actions";

/** One stage row as the server page drew it: its cells after the grip and number. */
interface StageRow {
  id: string;
  slug: string;
  name: string;
  hue: Hue;
  /** Won and lost: no grip, and nothing is dragged past them. */
  locked: boolean;
  cells: ReactNode;
}

/**
 * A pipeline's stages as table rows an admin drags into order (Corwin).
 * The ⋯ menu's Move up and Move down stay beside the grip as the way in
 * without a drag, and Alt+↑/↓ works on the grip. A drop is saved as "after
 * that stage", shown at once and put back if refused.
 */
export function StageRows({ pipelineId, rows, editable }: { pipelineId: string; rows: StageRow[]; editable: boolean }) {
  const t = useTranslations("configKit");
  const [, startTransition] = useTransition();
  const [order, setOrder] = useOptimistic(rows);
  const sortable = useSortable({
    items: order,
    keyOf: (row) => row.id,
    labelOf: (row) => row.name,
    locked: (row) => row.locked,
    onChange: (next, moved) =>
      startTransition(async () => {
        setOrder(next);
        const after = anchorBefore(next, next.indexOf(moved))?.slug ?? null;
        try {
          const result = await moveStageAfterAction(pipelineId, moved.slug, after);
          if (result.error) toast(t("moveFailed", { label: moved.name }), { tone: "danger", description: result.error });
          else if (result.notice) toast(result.notice, { tone: "success" });
        } catch (error) {
          toastError(t("moveFailed", { label: moved.name }), error);
        }
      }),
  });

  return (
    <tbody>
      {sortable.items.map((row, index) => (
        <tr key={row.id} {...sortable.item(row.id)} className="data-dragging:bg-accent-50">
          <Td className="max-sm:hidden">
            <span className="flex items-center gap-1">
              {editable && !row.locked ? (
                <IconButton
                  type="button"
                  aria-label={t("drag", { label: row.name })}
                  title={t("dragHint")}
                  className="shrink-0 cursor-grab touch-none text-muted-foreground"
                  {...sortable.grip(row.id)}
                >
                  <GripVertical aria-hidden className="size-4" />
                </IconButton>
              ) : editable ? (
                // Won and lost keep their place: a gap where the grip would be keeps the numbers in line.
                <span aria-hidden className="w-(--fx-control-h-sm) shrink-0" />
              ) : null}
              <span className={`tag tag-${row.hue} inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-xs font-semibold tabular-nums`}>
                {index + 1}
              </span>
              {/* Where a screen reader hears each move: a <tbody> holds only rows, so it rides in the first. */}
              {index === 0 ? sortable.announcer : null}
            </span>
          </Td>
          {row.cells}
        </tr>
      ))}
    </tbody>
  );
}
