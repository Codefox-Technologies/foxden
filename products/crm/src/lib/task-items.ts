import type { TaskItem } from "@/components/task-panel";
import { formatDate, formatDateTime } from "@/components/ui";
import type { Task } from "@/modules/tasks/service";

/** Map task rows to the TaskPanel's serializable, pre-formatted shape. */
export function toTaskItems(tasks: Array<Task & { ownerName?: string | null }>, locale: string): TaskItem[] {
  const now = Date.now();
  return tasks.map((task) => ({
    id: task.id,
    title: task.title,
    kind: task.kind,
    // The SLA badge means a clock somebody promised a customer. `sla_kind` is
    // the only classification slot a task has, so play 19's rebooks ride it
    // too — they are not an SLA and must not wear its badge.
    isSla: task.slaKind === "first_response",
    isRebook: task.slaKind === "rebook",
    dueLabel: task.dueAt ? formatDateTime(task.dueAt, locale) : null,
    dueDay: task.dueAt ? formatDate(task.dueAt, locale) : null,
    owner: task.ownerName ?? null,
    overdue: !!task.dueAt && !task.completedAt && task.dueAt.getTime() < now,
    completed: !!task.completedAt,
  }));
}
