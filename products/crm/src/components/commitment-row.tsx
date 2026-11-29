import type { ReactNode } from "react";
import { CompleteTaskButton } from "@/app/(crm)/tasks/complete-button";
import { cx } from "@/components/ui";

/**
 * One commitment as Overview's Follow-ups draw it: a tick to complete it, what
 * it is, a line of who and what under it, and the due date, red once it has
 * passed. Overview groups these by company; the lead and the opportunity pages
 * list their own under Next steps.
 */
export function CommitmentRow({
  taskId,
  title,
  meta,
  due,
  overdue,
}: {
  taskId: string;
  title: ReactNode;
  /** The line under the title, or nothing. */
  meta?: ReactNode;
  due: string;
  overdue: boolean;
}) {
  return (
    <li className="flex items-start gap-3 px-4 py-3.5 sm:items-center sm:px-5" data-commitment-row>
      <div className="pt-0.5 sm:pt-0">
        <CompleteTaskButton taskId={taskId} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-sm leading-relaxed">{title}</div>
        {meta ? <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">{meta}</div> : null}
        <span className={cx("mt-1 block text-xs sm:hidden", overdue ? "text-danger-700" : "text-muted-foreground")}>{due}</span>
      </div>
      <span className={cx("hidden shrink-0 text-xs tabular-nums sm:block", overdue ? "text-danger-700" : "text-muted-foreground")}>{due}</span>
    </li>
  );
}
