import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache, type ReactNode } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import {
  ArchiveRestore,
  ArrowLeft,
  ArrowUpRight,
  Bell,
  CalendarClock,
  CalendarDays,
  CalendarPlus,
  CircleCheck,
  EyeOff,
  Handshake,
  MessageSquare,
  NotebookPen,
  Pencil,
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  Plus,
  RotateCcw,
  Send,
  Siren,
  Timer,
  type LucideIcon,
} from "lucide-react";
import { db } from "@/db/client";
import { features } from "@/config/env";
import { requireUser } from "@/lib/session";
import { businessIsoString } from "@/common/business-days";
import { listUsers } from "@/modules/auth/service";
import { personAvatar } from "@/modules/contacts/avatar";
import { humanizeOption } from "@/modules/leads/constants";
import { getTaskDetail, type TaskDetail, type TaskHistoryEntry } from "@/modules/tasks/service";
import { getSettings } from "@/modules/settings/registry";
import { contactSource } from "@/db/schema";
import { ReplyTaskSourcesSetting, TaskRemindersSetting } from "../../card-setting";
import { BusinessClockPopup } from "../../business-clock";
import { Popup } from "@/components/popup";
import { CompanyMark } from "@/components/company-mark";
import { Badge, formatDate, formatDateTime, timeAgo } from "@/components/ui";
import { ClampedText } from "@/components/record/clamped-text";
import { OwnerPicker } from "@/components/record/owner-picker";
import { CardHead, Fact, Facts, MetricStrip, RecordCard, RecordColumns, RecordHeader, Unset, type Metric } from "@/components/record/parts";
import styles from "@/components/record/record.module.css";
import { Avatar, Person } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { assignTaskAction } from "../../task-actions";
import { SendRebookButton } from "../rebook-button";
import { TaskKindIcon, taskKind } from "../task-kind";
import { EditTaskForm, TaskDoneButton, TaskMenu } from "./task-controls";
import { ModalRecord } from "@/components/modal";
import { HeadBand } from "@brand/react/Frame";

export const dynamic = "force-dynamic";

// Cached per request so the tab title and the page share one read.
const taskRow = cache((id: string) => getTaskDetail(db, id, { includeIdentity: true }));

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  return { title: (await taskRow(id))?.task.title ?? "Task" };
}

const STATE_TONE = { open: "accent", overdue: "serious", done: "good", dismissed: "neutral" } as const;

const HISTORY_ICON: Record<TaskHistoryEntry["action"], LucideIcon> = {
  created: Plus,
  updated: Pencil,
  completed: CircleCheck,
  reopened: RotateCcw,
  dismissed: EyeOff,
  restored: ArchiveRestore,
  escalated: Siren,
  rebook_sent: Send,
};

/** Where the record chip goes; a partner's page only while the partners module is on. */
function recordHref(record: NonNullable<TaskDetail["record"]>): string | null {
  if (record.type === "partner") return features.module("partners") ? `/partners/${record.id}` : null;
  return `/${{ deal: "deals", lead: "leads", contact: "contacts", company: "companies" }[record.type]}/${record.id}`;
}

/** The calls report filtered to this number, as the task list's subject link opens it. */
const callHref = (number: string) =>
  `/reports?tab=calls&callDir=inbound&callRange=month&callQ=${encodeURIComponent(number)}`;

export default async function TaskPage({ params }: { params: Promise<{ id: string }> }) {
  const viewer = await requireUser();
  const [{ id }, t, tt, tc, tr, tm, tra, locale] = await Promise.all([
    params,
    getTranslations("tasks.detail"),
    getTranslations("tasks"),
    getTranslations("common"),
    getTranslations("reports"),
    getTranslations("meetingsBox"),
    getTranslations("record.activity"),
    getLocale(),
  ]);
  const detail = await taskRow(id);
  if (!detail) notFound();
  const [users, settings] = await Promise.all([listUsers(db), getSettings(db)]);
  const { task, state, owner, createdBy, record, contact, company, call, origin, meeting, history } = detail;
  const now = new Date();
  const kindKey = taskKind(task);
  const kindLabel = tt(`kinds.${kindKey}`);
  const open = state === "open" || state === "overdue";
  const userById = new Map(users.map((u) => [u.id, u]));
  // The agent is no assignee, but a task it already owns keeps showing its owner.
  const people = users
    .filter((u) => (!u.disabledAt && u.kind === "person") || u.id === task.ownerId)
    .map((u) => ({ id: u.id, name: u.name }));
  const slaLabel = task.slaKind ? tt(`kinds.${task.slaKind}`) : null;

  const editForm = (
    <EditTaskForm
      taskId={task.id}
      dueLocked={task.slaKind === "first_response"}
      people={people}
      defaults={{
        title: task.title,
        body: task.body ?? "",
        due: task.dueAt ? businessIsoString(task.dueAt).slice(0, 16) : "",
        ownerId: task.ownerId ?? "",
      }}
    />
  );
  const pencil = (
    <Popup variant="icon" ariaLabel={t("editTitle")} icon={<Pencil className="size-3.5" aria-hidden />} title={t("editTitle")} description={t("editDescription")} dialogSize="lg">
      {editForm}
    </Popup>
  );

  // The record it is for, with its face or logo, as one chip that opens it.
  const href = record ? recordHref(record) : null;
  const recordFace = !record ? null
    : record.type === "lead" || record.type === "contact" ? <Avatar name={record.name} image={contact?.avatarUrl} hue={personHue(contact?.id)} person={contact?.id} size="xs" />
    : record.type === "partner" ? <Handshake size={14} aria-hidden />
    : company?.name ? <CompanyMark name={company.name} image={company.logoUrl} size="xs" />
    : null;
  const recordChip = record ? (
    <ChipLink href={href}>
      {recordFace}
      <span className={styles.chipLabel}>{t(`record.${record.type}`)}</span>
      <span>{record.name}</span>
      {href ? <ArrowUpRight size={14} className="shrink-0 text-accent-700" aria-hidden /> : null}
    </ChipLink>
  ) : call?.externalNumber ? (
    <ChipLink href={callHref(call.externalNumber)}>
      <PhoneMissed size={14} aria-hidden />
      <span className="tabular-nums">{call.externalNumber}</span>
      <ArrowUpRight size={14} className="shrink-0 text-accent-700" aria-hidden />
    </ChipLink>
  ) : null;

  // The first-response clock is the one SLA with a verdict: met when done by its date.
  const slaHint =
    task.slaKind !== "first_response" || !task.dueAt ? null
    : task.completedAt ? (task.completedAt <= task.dueAt ? t("tiles.slaMet") : t("tiles.slaMissed"))
    : state === "overdue" ? t("tiles.slaMissed")
    : state === "open" ? t("tiles.slaRunning")
    : null;
  const metrics: Metric[] = [
    {
      key: "due",
      icon: CalendarClock,
      label: t("tiles.due"),
      value: task.dueAt ? timeAgo(task.dueAt, locale) : t("tiles.noDate"),
      hint: task.dueAt ? formatDateTime(task.dueAt, locale) : null,
      warn: state === "overdue",
    },
    {
      key: "created",
      icon: CalendarPlus,
      label: t("tiles.created"),
      value: timeAgo(task.createdAt, locale),
      hint: createdBy ? t("by", { name: createdBy.name }) : formatDate(task.createdAt, locale),
    },
    {
      key: "reminders",
      icon: Bell,
      label: t("tiles.reminders"),
      value: t("tiles.remindersValue", { sent: task.remindersSent.length }),
      // Which went: an hour before, 15 minutes before, at the due time.
      hint: task.remindersSent.length
        ? task.remindersSent.map((mark) => (t.has(`tiles.sent.${mark}`) ? t(`tiles.sent.${mark}`) : mark)).join(", ")
        : !task.dueAt ? t("noDue") : !task.ownerId ? t("tiles.noOwner") : open ? t("tiles.noneYet") : null,
    },
    {
      key: "sla",
      icon: Timer,
      label: t("tiles.sla"),
      value: slaLabel ?? t("tiles.none"),
      hint: slaHint,
      text: true,
    },
    ...(task.completedAt || task.dismissedAt
      ? [
          {
            key: "closed",
            icon: task.dismissedAt ? EyeOff : CircleCheck,
            label: task.dismissedAt ? t("tiles.dismissed") : t("tiles.completed"),
            value: timeAgo((task.dismissedAt ?? task.completedAt)!, locale),
            hint: formatDateTime((task.dismissedAt ?? task.completedAt)!, locale),
          },
        ]
      : []),
  ];

  const historyLine = (entry: TaskHistoryEntry) => {
    if (entry.action === "created" && !entry.actorName) return t("actions.createdAuto");
    if (entry.action === "updated")
      return t("actions.updated", {
        fields: new Intl.ListFormat("en-GB").format(
          Object.keys(entry.changes ?? {}).map((key) => (t.has(`fieldNames.${key}`) ? t(`fieldNames.${key}`) : key)),
        ),
      });
    return t(`actions.${entry.action}`);
  };
  // What a due date or an owner moved from and to; a title or notes change is named, not quoted.
  const changeValue = (key: string, value: unknown) =>
    key === "dueAt" ? (value ? formatDateTime(String(value), locale) : t("noDue"))
    : key === "ownerId" ? (value ? (userById.get(String(value))?.name ?? String(value)) : t("unassigned"))
    : null;
  const outcome = (key: string | null) =>
    !key ? null : tr.has(`callOutcomes.${key}`) ? tr(`callOutcomes.${key}`) : humanizeOption(key);

  const face = <TaskKindIcon kind={kindKey} label={kindLabel} size="xl" />;
  return (
    <ModalRecord face={face} name={task.title}>
    <div className="mx-auto w-full max-w-[1360px] space-y-6">
      <HeadBand composition="record">
        <Link href="/tasks" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-accent-700">
          <ArrowLeft size={14} aria-hidden />
          {t("breadcrumb")}
        </Link>

        <RecordHeader
          kind="task"
          face={face}
          title={task.title}
          badges={<Badge tone={STATE_TONE[state]}>{t(`states.${state}`)}</Badge>}
          subtitle={
            <>
              <span>{kindLabel}</span>
              <span aria-hidden>·</span>
              <span className={state === "overdue" ? "font-medium text-danger-700" : undefined}>
                {task.dueAt ? t("dueOn", { date: formatDateTime(task.dueAt, locale) }) : t("noDue")}
              </span>
            </>
          }
          actions={
            <>
              {state !== "dismissed" ? <TaskDoneButton taskId={task.id} done={state === "done"} /> : null}
              {task.slaKind === "rebook" && open ? <SendRebookButton taskId={task.id} label={tt("sendRebook")} button /> : null}
              <Popup size="default" label={tc("edit")} title={t("editTitle")} description={t("editDescription")} dialogSize="lg">
                {editForm}
              </Popup>
              {state !== "done" ? <TaskMenu taskId={task.id} dismissed={state === "dismissed"} /> : null}
            </>
          }
          facts={
            <>
              <OwnerPicker
                assign={assignTaskAction.bind(null, task.id)}
                owner={owner ? { id: owner.id, name: owner.name, image: personAvatar(null, owner.email) } : null}
                people={people}
                label={t("facts.owner")}
                unassigned={t("unassigned")}
              />
              <span>
                {createdBy
                  ? t("createdBy", { ago: timeAgo(task.createdAt, locale), name: createdBy.name })
                  : t("createdAgo", { ago: timeAgo(task.createdAt, locale) })}
              </span>
            </>
          }
          chips={recordChip}
        />
      </HeadBand>

      <MetricStrip label={t("details")} metrics={metrics} />

      <RecordColumns
        work={
          <>
            <RecordCard title={t("notes")} head={pencil}>
              {task.body ? (
                <div className="px-5 py-4">
                  {/* A long note (an agent's research) reads as its first lines, as Activity does. */}
                  <ClampedText text={task.body} more={tra("readMore")} less={tra("readLess")} className="text-sm break-words whitespace-pre-wrap" />
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-4 text-sm text-muted-foreground">
                  {t("noNotes")}
                  <Popup variant="link" label={t("addNotes")} title={t("editTitle")} description={t("editDescription")} dialogSize="lg">
                    {editForm}
                  </Popup>
                </div>
              )}
            </RecordCard>

            {call || origin || meeting ? (
              <RecordCard title={t("origin")}>
                <ul className="divide-y divide-border/60">
                  {call ? (
                    <OriginRow
                      icon={call.direction === "outbound" ? PhoneOutgoing : call.connected ? PhoneIncoming : PhoneMissed}
                      title={t(call.direction === "outbound" ? "call.outbound" : call.connected ? "call.inboundAnswered" : "call.inbound", {
                        number: call.externalNumber ?? t("call.unknown"),
                      })}
                      meta={[
                        formatDateTime(call.startedAt, locale),
                        call.talkTimeSec > 0 ? t("call.talk", { seconds: call.talkTimeSec }) : null,
                        outcome(call.outcome),
                      ]}
                      href={call.externalNumber ? callHref(call.externalNumber) : null}
                      linkLabel={t("call.open")}
                    >
                      {call.aiSummary ? <p className="mt-2 line-clamp-3 text-sm text-muted-foreground">{call.aiSummary}</p> : null}
                    </OriginRow>
                  ) : null}
                  {origin ? (
                    <OriginRow
                      icon={origin.kind === "call" ? Phone : origin.kind === "meeting" ? CalendarDays : origin.kind === "note" ? NotebookPen : MessageSquare}
                      title={origin.title}
                      meta={[t("logged", { date: formatDateTime(origin.occurredAt, locale) })]}
                      href={href}
                      linkLabel={t("openRecord")}
                    />
                  ) : null}
                  {meeting ? (
                    <OriginRow
                      icon={CalendarDays}
                      title={t("meeting", { date: formatDateTime(meeting.scheduledAt, locale) })}
                      meta={[t("meetingOutcome", { outcome: tm.has(`outcomes.${meeting.outcome}`) ? tm(`outcomes.${meeting.outcome}`) : humanizeOption(meeting.outcome) })]}
                      href={meeting.leadId ? `/leads/${meeting.leadId}` : null}
                      linkLabel={t("openRecord")}
                    />
                  ) : null}
                </ul>
              </RecordCard>
            ) : null}
          </>
        }
        facts={
          <RecordCard title={t("details")} head={pencil}>
            <Facts>
              <Fact label={t("facts.kind")}>{kindLabel}</Fact>
              <Fact label={t("facts.sla")}>
                {slaLabel ?? <Unset>{t("tiles.none")}</Unset>}
                {/* Which new leads get a reply task at all is the team's (Corwin). */}
                {task.slaKind === "first_response" ? (
                  <ReplyTaskSourcesSetting
                    sources={settings.replyTaskSources}
                    days={settings.firstResponseBusinessDays}
                    noun={settings.leadNoun}
                    options={contactSource.enumValues.map((value) => ({ value, label: tc(`sourceChannels.${value}`) }))}
                  />
                ) : null}
              </Fact>
              <Fact label={t("facts.due")}>
                {task.dueAt ? formatDateTime(task.dueAt, locale) : <Unset>{t("noDue")}</Unset>}
                {/* Due dates count working days and hours, which are the workspace's (Corwin). */}
                {viewer.role === "admin" ? <BusinessClockPopup pencil label="Change the working days and hours" /> : null}
              </Fact>
              {/* The reminder pop-ups' minutes are the team's (INT-10, the configuration plan's Day 6). */}
              <Fact label={t("facts.reminders")}>
                {settings.taskReminderMinutes.length
                  ? t("facts.remindersAt", { minutes: settings.taskReminderMinutes.map((m) => (m % 60 === 0 ? `${m / 60} h` : `${m} min`)).join(", ") })
                  : t("facts.remindersDueOnly")}
                <TaskRemindersSetting minutes={settings.taskReminderMinutes} />
              </Fact>
              <Fact label={t("facts.owner")}>
                {owner ? <Person name={owner.name} image={personAvatar(null, owner.email)} hue={personHue(owner.id)} person={owner.id} size="xs" /> : <Unset>{t("unassigned")}</Unset>}
                {/* A fresh install names no delivery owner, so every kickoff waits here: say where a manager names one. */}
                {task.slaKind === "kickoff" && !owner && viewer.role === "admin" ? (
                  <Link href="/settings/options#kickoff" className="mt-1 block text-xs font-medium text-accent-700 hover:underline">
                    {t("setDeliveryOwner")}
                  </Link>
                ) : null}
              </Fact>
              <Fact label={t("facts.created")}>{formatDateTime(task.createdAt, locale)}</Fact>
              <Fact label={t("facts.escalated")}>
                {task.escalatedAt ? formatDateTime(task.escalatedAt, locale) : <Unset>{t("facts.notEscalated")}</Unset>}
              </Fact>
              {task.completedAt ? <Fact label={t("tiles.completed")}>{formatDateTime(task.completedAt, locale)}</Fact> : null}
              {task.dismissedAt ? <Fact label={t("tiles.dismissed")}>{formatDateTime(task.dismissedAt, locale)}</Fact> : null}
            </Facts>
          </RecordCard>
        }
        history={
          // Built like Activity, so it stretches down to the Details beside it
          // (RecordColumns): the cap sits on the inner box and the scroller
          // takes whatever height the column gives it.
          <section className="fx-card flex flex-col overflow-hidden">
            <CardHead title={t("history")} />
            <div className="flex-auto overflow-y-auto overscroll-contain">
              {/* Newest first, as Activity reads. */}
              <ol className="max-h-[min(60dvh,520px)] space-y-4 px-5 py-4">
                {[...history].reverse().map((entry, i) => {
                  const Icon = HISTORY_ICON[entry.action];
                  const moved = Object.entries(entry.changes ?? {}).filter(([key]) => key === "dueAt" || key === "ownerId");
                  return (
                    <li key={`${entry.action}-${i}`} className="grid grid-cols-[32px_minmax(0,1fr)_auto] items-start gap-3">
                      <span className="grid size-8 place-items-center rounded-full border border-border bg-[var(--fx-surface)] text-muted-foreground">
                        <Icon size={15} aria-hidden />
                      </span>
                      <div className="min-w-0 pt-1.5">
                        <p className="text-sm">
                          <span className="font-medium">{historyLine(entry)}</span>
                          {entry.actorName ? <span className="text-muted-foreground"> {t("by", { name: entry.actorName })}</span> : null}
                        </p>
                        {moved.map(([key, change]) => (
                          <p key={key} className="mt-0.5 text-xs text-muted-foreground">
                            {t(`fields.${key === "dueAt" ? "due" : "owner"}`)}: {changeValue(key, change.from)} → {changeValue(key, change.to)}
                          </p>
                        ))}
                      </div>
                      <time dateTime={entry.at.toISOString()} className="pt-2 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                        {formatDateTime(entry.at, locale)}
                      </time>
                    </li>
                  );
                })}
              </ol>
            </div>
          </section>
        }
      />
    </div>
    </ModalRecord>
  );
}

/** The record chip: a link when it has somewhere to go. */
function ChipLink({ href, children }: { href: string | null; children: ReactNode }) {
  return href ? (
    <Link href={href} className={`${styles.chip} pr-2.5 hover:border-[var(--fx-accent)]`}>
      {children}
    </Link>
  ) : (
    <span className={`${styles.chip} pr-2.5`}>{children}</span>
  );
}

/** One thing the task came from: what it was, when, and the way to it. */
function OriginRow({
  icon: Icon,
  title,
  meta,
  href,
  linkLabel,
  children,
}: {
  icon: LucideIcon;
  title: string;
  meta: Array<string | null>;
  href: string | null;
  linkLabel: string;
  children?: ReactNode;
}) {
  return (
    <li className="flex items-start gap-3 px-5 py-4">
      <span className="grid size-8 shrink-0 place-items-center rounded-full bg-[var(--fx-accent-soft)] text-[var(--fx-accent-ink)]">
        <Icon size={15} aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{title}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">{meta.filter(Boolean).join(" · ")}</p>
        {children}
      </div>
      {href ? (
        <Link href={href} className="inline-flex shrink-0 items-center gap-1 pt-0.5 text-xs font-medium text-accent-700 hover:underline">
          {linkLabel}
          <ArrowUpRight size={14} aria-hidden />
        </Link>
      ) : null}
    </li>
  );
}
