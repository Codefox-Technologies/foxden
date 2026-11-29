import Link from "next/link";
import { Phone } from "lucide-react";
import { Person } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { EmptyState } from "@brand/react/feedback";
import { Card, formatDate } from "@/components/ui";
import { CommitmentRow } from "@/components/commitment-row";
import { CompanyMark } from "@/components/company-mark";
import { TaskSubjectLink } from "@/components/task-subject-link";
import type { TaskWithRefs } from "@/modules/tasks/service";

const subjectKey = (task: TaskWithRefs) =>
  task.dealId ?? task.partnerId ?? task.contactId ?? task.subjectId ?? task.callId ?? task.id;

/** Groups only this preview. Counts describe shown rows, never the whole account. */
export function WeekCommitments({ tasks, team, now, locale, labels }: {
  tasks: TaskWithRefs[];
  team: boolean;
  now: Date;
  locale: string;
  labels: {
    unassigned: string;
    noDueDate: string;
    other: string;
    empty: string;
    emptyHint: string;
    shown: (count: number) => string;
  };
}) {
  const groups = new Map<string, TaskWithRefs[]>();
  for (const task of tasks) {
    const key = task.companyId ? `company:${task.companyId}`
      : task.contactId ? `contact:${task.contactId}` : "other";
    groups.set(key, [...(groups.get(key) ?? []), task]);
  }
  if (!tasks.length) return <Card><EmptyState bare moment="empty" title={labels.empty} hint={labels.emptyHint} /></Card>;

  return <div className="space-y-4">{[...groups.entries()].map(([key, rows]) => {
    const first = rows[0]!;
    const commonOwner = rows.every((task) => task.ownerId === first.ownerId);
    const commonSubject = rows.every((task) => subjectKey(task) === subjectKey(first));
    const namedCompany = Boolean(first.companyId && first.companyName);
    return <Card key={key} className="overflow-hidden" data-commitment-group={key}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-secondary/30 px-4 py-3 sm:px-5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
          {namedCompany ? <>
            <Link href={`/companies/${first.companyId}`} className="inline-flex items-center gap-3 text-sm font-semibold hover:text-accent-700">
              <CompanyMark name={first.companyName!} image={first.companyLogoUrl} />
              {first.companyName}
            </Link>
            {commonSubject && first.subjectType !== "company" && <span className="inline-flex text-xs text-muted-foreground">
              <TaskSubjectLink task={first} fallback={null} />
            </span>}
          </> : first.contactId ? <span className="text-sm font-semibold"><TaskSubjectLink task={first} fallback={labels.other} /></span> : <>
            <span className="flex size-8 items-center justify-center rounded-lg bg-secondary text-muted-foreground"><Phone size={16} aria-hidden /></span>
            <h3 className="text-sm font-semibold">{labels.other}</h3>
          </>}
        </div>
        <div className="flex items-center gap-4 text-xs text-muted-foreground">
          <span>{labels.shown(rows.length)}</span>
          {team && commonOwner && (first.ownerName ? <Person name={first.ownerName} hue={personHue(first.ownerId)} person={first.ownerId} size="sm" /> : <span>{labels.unassigned}</span>)}
        </div>
      </div>
      <ul className="divide-y divide-border/60">{rows.map((task) => <CommitmentRow key={task.id} taskId={task.id}
        title={<Link href={`/tasks/${task.id}`} className="hover:text-accent-700">{task.title}</Link>}
        // The record rides under the title wherever the group's head does not already name it.
        meta={(!commonSubject || key === "other" || (team && !commonOwner)) && <>
          {(!commonSubject || key === "other") && <TaskSubjectLink task={task} fallback={null} />}
          {team && !commonOwner && (task.ownerName ? <Person name={task.ownerName} hue={personHue(task.ownerId)} person={task.ownerId} size="xs" /> : labels.unassigned)}
        </>}
        due={task.dueAt ? formatDate(task.dueAt, locale) : labels.noDueDate}
        overdue={Boolean(task.dueAt && task.dueAt < now)} />)}</ul>
    </Card>;
  })}</div>;
}
