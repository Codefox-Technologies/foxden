"use client";

import { useOptimistic, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { ArrowUpRight, Check, Mail, Phone, Plus, Sparkles } from "lucide-react";
import { Person } from "@brand/react/Avatar";
import { toastError } from "@brand/react/toast-store";
import { cx } from "@/components/ui";
import { CommitmentRow } from "@/components/commitment-row";
import { Popup } from "@/components/popup";
import { LogTaskForm, type TaskItem } from "@/components/task-panel";
import { CompleteTaskButton } from "@/app/(crm)/tasks/complete-button";
import { SendRebookButton } from "@/app/(crm)/tasks/rebook-button";
import { completeTaskAction } from "@/app/(crm)/timeline-actions";
import { CardHead } from "./parts";

/** Something on the record that is waiting on a person: a meeting without an outcome, paper to send, a close date gone by. */
export interface Attention {
  key: string;
  title: string;
  hint: string;
  /** The way to settle it: a link into the page, or the control itself (a dialog's button). */
  action: { href: string; label: string } | ReactNode;
}

const isLink = (action: Attention["action"]): action is { href: string; label: string } =>
  typeof action === "object" && action !== null && "href" in action;

/**
 * What happens next on the record, the same on the lead and the opportunity.
 * The most pressing thing sits in focus on the accent fill: what is waiting on
 * someone, else the earliest open task, with the action that settles it. Anything
 * else waiting follows as a line, then the open tasks as Overview's Follow-ups
 * list them: a tick, the title, who it is for and the due day, red once passed.
 * Schedule task and the completed tasks open in dialogs; a task reaches the
 * owner's task list and reminders.
 */
export function RecordCommitments({
  subject,
  tasks,
  attention,
  call,
  email,
}: {
  /** Who a scheduled task hangs off: the lead's person, the opportunity, the
   *  partner or the company. Without one there is no Schedule. */
  subject?: { contactId: string } | { dealId: string } | { partnerId: string } | { companyId: string };
  tasks: TaskItem[];
  attention: Attention[];
  /** How to reach the person for a call task: the header's Call, else nothing. */
  call: ReactNode;
  /** Their address, for an email task. */
  email: string | null;
}) {
  const t = useTranslations("record.next");
  const tp = useTranslations("taskPanel");
  const tc = useTranslations("common");
  const [pending, start] = useTransition();
  // A task ticked off here leaves the list at once; the action's answer
  // redraws the page, and a failure brings the task back with a message.
  const [ticked, tick] = useOptimistic<string[], string>([], (ids, id) => [...ids, id]);
  const shown = ticked.length ? tasks.map((task) => (ticked.includes(task.id) ? { ...task, completed: true } : task)) : tasks;
  const open = shown.filter((task) => !task.completed);
  const done = shown.filter((task) => task.completed);
  const [first, ...waiting] = attention;
  const focusTask = first ? undefined : open[0];
  const rest = focusTask ? open.slice(1) : open;
  const complete = (taskId: string) =>
    start(async () => {
      tick(taskId);
      try {
        await completeTaskAction(taskId);
      } catch (error) {
        toastError(t("completeFailed"), error);
      }
    });
  const actionOf = (action: Attention["action"], onFill: boolean) =>
    isLink(action) ? (
      <Link href={action.href} className={onFill ? FOCUS_BUTTON : "inline-flex items-center gap-1 text-xs font-medium text-accent-700 hover:underline"}>
        {action.label}
        <ArrowUpRight className={onFill ? "size-4" : "size-3.5"} aria-hidden />
      </Link>
    ) : (
      action
    );

  return (
    <section id="next-steps" aria-labelledby="next-title" className="fx-card scroll-mt-6 overflow-hidden">
      <CardHead id="next-title" title={t("title")}>
        {subject ? (
          <Popup label={t("schedule")} icon={<Plus className="size-3.5" aria-hidden />} title={t("scheduleTitle")} description={t("scheduleHint")}>
            <LogTaskForm {...subject} className="space-y-3 rounded-none border-0 bg-transparent p-0" />
          </Popup>
        ) : null}
      </CardHead>

      {first || focusTask || open.length === 0 ? (
        <div className="space-y-3 p-5">
          {first ? (
            <Focus kicker={t("waiting")} title={first.title} hint={first.hint}>
              {actionOf(first.action, true)}
            </Focus>
          ) : focusTask ? (
            <Focus
              kicker={
                focusTask.overdue
                  ? t("overdue", { when: focusTask.dueLabel ?? "" })
                  : focusTask.dueLabel
                    ? t("due", { when: focusTask.dueLabel })
                    : t("noDate")
              }
              title={<Link href={`/tasks/${focusTask.id}`} className="hover:underline">{focusTask.title}</Link>}
              hint={null}
            >
              {focusTask.kind === "call" && call ? call : null}
              {focusTask.kind === "email" && email ? (
                <a href={`mailto:${email}`} className={FOCUS_BUTTON}>
                  <Mail className="size-4" aria-hidden />
                  {t("emailNow")}
                </a>
              ) : null}
              {focusTask.about ? (
                <Link href={focusTask.about.href} className={FOCUS_GHOST}>
                  {focusTask.about.label}
                  <ArrowUpRight className="size-4" aria-hidden />
                </Link>
              ) : null}
              {focusTask.isRebook ? (
                <span className="rounded-lg bg-[var(--fx-accent-fill-ink)] p-1 text-foreground">
                  <SendRebookButton taskId={focusTask.id} label={tp("sendRebook")} />
                </span>
              ) : null}
              <button type="button" disabled={pending} onClick={() => complete(focusTask.id)} className={FOCUS_GHOST}>
                <Check className="size-4" aria-hidden />
                {t("markDone")}
              </button>
            </Focus>
          ) : (
            <div className="rounded-xl border border-dashed border-border px-5 py-6 text-center">
              <Sparkles className="mx-auto size-5 text-[var(--fx-accent-ink)]" aria-hidden />
              <p className="mt-2 text-sm font-medium">{t("emptyTitle")}</p>
            </div>
          )}
          {waiting.map((item) => (
            <div key={item.key} className="rounded-xl border border-border border-l-2 border-l-[var(--fx-warn)] bg-[var(--fx-surface)] px-4 py-3">
              <p className="text-sm font-medium">{item.title}</p>
              <p className="mt-1 text-xs text-muted-foreground">{item.hint}</p>
              <div className="mt-2">{actionOf(item.action, false)}</div>
            </div>
          ))}
        </div>
      ) : null}

      {rest.length > 0 ? (
        <ul className={cx("divide-y divide-border/60", (first || focusTask) && "border-t border-border/60")}>
          {rest.map((task) => (
            <CommitmentRow
              key={task.id}
              taskId={task.id}
              title={<Link href={`/tasks/${task.id}`} className="hover:text-accent-700">{task.title}</Link>}
              meta={
                <>
                  {task.about ? (
                    <Link href={task.about.href} className="inline-flex items-center gap-1 font-medium text-accent-700 hover:underline">
                      {task.about.label}
                      <ArrowUpRight size={12} aria-hidden />
                    </Link>
                  ) : null}
                  {task.owner ? <Person name={task.owner} size="xs" /> : <span>{tc("unassigned")}</span>}
                  {task.kind === "call" || task.kind === "email" ? (
                    <span className="inline-flex items-center gap-1">
                      {task.kind === "call" ? <Phone size={12} aria-hidden /> : <Mail size={12} aria-hidden />}
                      {tp(task.kind)}
                    </span>
                  ) : null}
                  {task.isRebook ? <SendRebookButton taskId={task.id} label={tp("sendRebook")} /> : null}
                </>
              }
              due={task.dueDay ?? tc("noDueDate")}
              overdue={task.overdue}
            />
          ))}
        </ul>
      ) : null}

      {done.length > 0 ? (
        <div className="border-t border-border/60 px-5 py-3">
          <Popup variant="link" label={t("completed", { count: done.length })} title={t("completedTitle")}>
            <ul className="space-y-2.5">
              {done.map((task) => (
                <li key={task.id} className="flex items-center gap-3">
                  <CompleteTaskButton taskId={task.id} completed />
                  <Link href={`/tasks/${task.id}`} className="text-sm text-muted-foreground line-through hover:text-accent-700">{task.title}</Link>
                </li>
              ))}
            </ul>
          </Popup>
        </div>
      ) : null}
    </section>
  );
}

/** The buttons on the accent fill: the fill's own ink as the ground, or as the line. */
const FOCUS_BUTTON =
  "fx-press inline-flex h-9 items-center gap-2 rounded-[var(--fx-radius)] bg-[var(--fx-accent-fill-ink)] px-3.5 text-sm font-semibold text-[var(--fx-accent-fill)] v9:bg-[var(--fx-accent-fill)] v9:text-[var(--fx-accent-fill-ink)]";
const FOCUS_GHOST =
  "fx-press inline-flex h-9 items-center gap-2 rounded-[var(--fx-radius)] border border-[var(--fx-accent-fill-ink)]/50 px-3.5 text-sm font-semibold text-[var(--fx-accent-fill-ink)] disabled:opacity-60 v9:border-[var(--fx-line-strong)] v9:text-[var(--fx-ink)]";

/** The one thing in focus, on the accent fill. Under den canon v9 a white card, its first action the
 *  primary: the accent fills a button, never a surface (canon 6). */
function Focus({ kicker, title, hint, children }: { kicker: string; title: ReactNode; hint: string | null; children: ReactNode }) {
  return (
    <div className="rounded-xl bg-[var(--fx-accent-fill)] p-5 text-[var(--fx-accent-fill-ink)] v9:border v9:border-[var(--fx-line)] v9:bg-[var(--fx-surface)] v9:text-[var(--fx-ink)]" data-focus>
      <p className="text-xs font-semibold tracking-wide uppercase opacity-80">{kicker}</p>
      <p className="mt-1.5 text-lg leading-snug font-semibold">{title}</p>
      {hint ? <p className="mt-1 text-sm opacity-85">{hint}</p> : null}
      {/* A dialog trigger or a call button dropped in here wears the fill's ink
          as its ground. Children only: a dialog opened from here keeps its own
          buttons' look. */}
      <div className="mt-4 flex flex-wrap items-center gap-2 [&>.fx-btn]:border-transparent [&>.fx-btn]:bg-[var(--fx-accent-fill-ink)] [&>.fx-btn]:text-[var(--fx-accent-fill)] [&>span>.fx-btn]:border-transparent [&>span>.fx-btn]:bg-[var(--fx-accent-fill-ink)] [&>span>.fx-btn]:text-[var(--fx-accent-fill)] v9:[&>.fx-btn]:[border-color:revert-layer] v9:[&>.fx-btn]:[background-color:revert-layer] v9:[&>.fx-btn]:[color:revert-layer] v9:[&>span>.fx-btn]:[border-color:revert-layer] v9:[&>span>.fx-btn]:[background-color:revert-layer] v9:[&>span>.fx-btn]:[color:revert-layer]">
        {children}
      </div>
    </div>
  );
}
