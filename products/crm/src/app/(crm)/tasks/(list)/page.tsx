import Link from "next/link";
import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { TaskSubjectLink } from "@/components/task-subject-link";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { NotificationRuleBell } from "@/components/notification-rule-bell";
import { notificationRule } from "@/modules/notifications/rules";
import { pageParam } from "@/lib/pager";
import { businessDayBounds } from "@/common/business-days";
import { enumParam, hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { listUsers } from "@/modules/auth/service";
import { personAvatar } from "@/modules/contacts/avatar";
import {
  TASK_DUE_FILTERS,
  TASK_KINDS,
  TASK_SLA_FILTERS,
  TASK_STATUSES,
  countTaskTabs,
  listOpenTasks,
  type TaskTab,
  type TaskWithRefs,
} from "@/modules/tasks/service";
import { Badge, LinkButton, NoValue, Pager, Table, Td, Th, cx, formatDate, formatDateTime } from "@/components/ui";
import { ViewSwitch } from "@/components/record-cards";
import { ListOptions } from "@/components/list-options";
import { RecordCalendar } from "@/components/record-calendar";
import { CALENDAR_CAP, calendarProps, calendarSetup, fieldValue, recordDay } from "@/modules/calendar/service";
import { CALENDAR_PARAMS } from "@/modules/calendar/days";
import { EmptyState, PageHeader } from "@brand/react/feedback";
import { Person } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { FilterMenu } from "@brand/react/Filter";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { CompanyMark } from "@/components/company-mark";
import { ListFilterBar } from "@/components/list-filter-bar";
import { SavedViews } from "@/components/saved-views";
import { PagePastEnd } from "@/components/page-past-end";
import { Plus } from "lucide-react";
import { Popup } from "@/components/popup";
import { LogTaskForm } from "@/components/task-panel";
import { CompleteTaskButton } from "../complete-button";
import { SendRebookButton } from "../rebook-button";
import { TaskKindIcon, taskKind } from "../task-kind";
import { HeadBand } from "@brand/react/Frame";
import { ReaderTimeline } from "@brand/react/ReaderTimeline";
import { displayTimeZone } from "@/common/time-zone";

export const dynamic = "force-dynamic";
export const metadata = { title: "Tasks" };

const PAGE_SIZE = 50;

/**
 * The tabs, each a status and a due window the list already filtered by, so
 * the links Overview, Reports and the morning digest send (`status=overdue`,
 * `due=today`, `owner=…`) still land on their tab.
 */
const TAB_QUERY: Record<TaskTab, { status?: string; due?: string }> = {
  open: {},
  overdue: { status: "overdue" },
  today: { due: "today" },
  upcoming: { due: "upcoming" },
  none: { due: "none" },
  done: { status: "done" },
  dismissed: { status: "dismissed" },
};

export default async function TasksPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const t = await getTranslations("tasks");
  const tc = await getTranslations("common");
  const tl = await getTranslations("leads");
  const locale = await getLocale();
  const params = await searchParams;
  // A missed-call push used to open `/tasks?task=…`, which the list ignored.
  const legacyTask = textParam(params.task);
  if (legacyTask) redirect(`/tasks/${encodeURIComponent(legacyTask)}`);

  // `timeline` is the table's page of tasks drawn by date; it is offered only where that page can be (below).
  const asked = enumParam(params.view, ["table", "cards", "calendar", "timeline"] as const, "table");
  const page = pageParam(params.page);
  const query = textParam(params.q);
  const ownerParam = textParam(params.owner);
  const sla = enumParam(params.sla, TASK_SLA_FILTERS);
  const kind = enumParam(params.kind, TASK_KINDS);
  const status = enumParam(params.status, TASK_STATUSES, "open");
  // A due window only describes the open bucket.
  const due = status === "open" ? enumParam(params.due, TASK_DUE_FILTERS) : undefined;
  const tab: TaskTab =
    status === "done" || status === "dismissed" || status === "overdue"
      ? status
      : due === "week" || due === "later"
        ? "upcoming"
        : (due ?? "open");

  const filters = { ownerId: ownerParam, slaKind: sla, kind, query };
  // The calendar (Corwin): the same tasks, on the days of their due date or another.
  const calendar = asked === "calendar" ? await calendarSetup(db, "tasks", params) : null;
  const [{ rows: tasks, total, byWindow, byOwner }, counts, users] = await Promise.all([
    listOpenTasks(db, {
      ...filters,
      includeIdentity: true,
      status,
      due,
      ...(calendar ? { within: calendar.within, limit: CALENDAR_CAP } : { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }),
    }),
    countTaskTabs(db, filters),
    listUsers(db),
  ]);
  const now = new Date();
  // The timeline puts each task at the date the table's date column shows (done, dismissed, else due), so it is
  // offered only where every task on the page has that date; asked for where it is not, the page is the table.
  const shownAt = (task: TaskWithRefs) => task.dismissedAt ?? task.completedAt ?? task.dueAt;
  const dated = !calendar && tasks.length > 0 && tasks.every((task) => shownAt(task));
  const view = asked === "timeline" && !dated ? "table" : asked;
  const listModes = dated ? (["table", "cards", "calendar", "timeline"] as const) : (["table", "cards", "calendar"] as const);
  const tw = await getTranslations("common.views");
  const todayEnd = businessDayBounds(now).end;
  const people = new Map(users.map((u) => [u.id, u]));
  const ownerName = ownerParam === "unassigned" ? tc("unassigned") : ownerParam ? people.get(ownerParam)?.name : undefined;

  /** This list with one thing changed; the page is dropped, since a new filter is a new list. */
  const listHref = (extra: Record<string, string | undefined> = {}) =>
    hrefWith("/tasks", {
      q: query,
      owner: ownerParam,
      sla,
      kind,
      status: status === "open" ? undefined : status,
      due,
      view: view === "table" ? undefined : view,
      // The calendar's date and days ride along, so a tab keeps the calendar on screen.
      ...(calendar ? Object.fromEntries(CALENDAR_PARAMS.map((k) => [k, textParam(params[k])])) : {}),
      ...extra,
    });
  const tabHref = (value: TaskTab) => listHref({ status: undefined, due: undefined, ...TAB_QUERY[value] });
  // Every filter on screen, or the CSV is a different list under this one's name.
  const exportHref = hrefWith("/api/tasks/export", { q: query, status, owner: ownerParam, sla, kind, due });
  const filtered = Boolean(query || ownerParam || sla || kind);

  const activeFilters = [
    query && `“${query}”`,
    ownerName,
    sla && t(`filters.sla.${sla}`),
    kind && t(`filters.kind.${kind}`),
  ].filter((v): v is string => Boolean(v));

  // Who has how much in the tab on screen, beside each name: the "who is
  // buried" the workload chart drew above the list.
  const ownerHint = (id: string | null) => {
    const row = byOwner.find((o) => o.ownerId === id);
    if (!row) return 0;
    return tab === "open" && row.overdue > 0 ? `${row.open} · ${t("overdueOf", { count: row.overdue })}` : row.open;
  };

  const subject = (task: TaskWithRefs) => (
    <span className="flex min-w-0 items-center gap-2">
      {/* An opportunity has no face of its own; its company's logo stands in. */}
      {task.dealId && task.companyName ? <CompanyMark name={task.companyName} image={task.companyLogoUrl} size="xs" /> : null}
      <span className="min-w-0 truncate">
        <TaskSubjectLink task={task} fallback={<NoValue />} className="hover:text-accent-700" />
      </span>
    </span>
  );
  const dueOf = (task: TaskWithRefs) => {
    if (task.dismissedAt) return <span className="text-muted-foreground">{formatDate(task.dismissedAt, locale)}</span>;
    if (task.completedAt) return <span className="text-muted-foreground">{formatDate(task.completedAt, locale)}</span>;
    if (!task.dueAt) return <NoValue />;
    const overdue = task.dueAt < now;
    return (
      // Wraps under the date where the column is narrow (768-1279), rather than the chip clipped to its first letter.
      <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className="whitespace-nowrap tabular-nums text-foreground/80">{formatDateTime(task.dueAt, locale)}</span>
        {overdue ? <Badge tone="serious">{t("badge.overdue")}</Badge> : task.dueAt < todayEnd ? <Badge tone="accent">{t("badge.today")}</Badge> : null}
      </span>
    );
  };
  const ownerOf = (task: TaskWithRefs) => {
    const owner = task.ownerId ? people.get(task.ownerId) : undefined;
    return owner ? (
      <Person name={owner.name} image={personAvatar(null, owner.email)} hue={personHue(owner.id)} person={owner.id} size="xs" />
    ) : (
      <span className="text-xs text-muted-foreground capitalize">{tc("unassigned")}</span>
    );
  };
  // The quick actions sit above the row's link (globals.css lifts them).
  const rebook = (task: TaskWithRefs) =>
    task.slaKind === "rebook" && !task.completedAt && !task.dismissedAt ? <SendRebookButton taskId={task.id} label={t("sendRebook")} /> : null;
  const tick = (task: TaskWithRefs) =>
    task.dismissedAt ? null : <CompleteTaskButton taskId={task.id} completed={!!task.completedAt} />;
  // The kind in words under the title, and the play behind it when that is
  // something else (an email that is a rebook): "Email · Rebook".
  const kindLine = (task: TaskWithRefs) => {
    const kindKey = taskKind(task);
    const play = task.slaKind && task.slaKind !== kindKey && t.has(`kinds.${task.slaKind}`) ? t(`kinds.${task.slaKind}`) : null;
    return [t(`kinds.${kindKey}`), play].filter(Boolean).join(" · ");
  };
  // Who the person or opportunity belongs to, under it; a company's own task has nothing to add.
  const subjectLine = (task: TaskWithRefs) => (task.subjectType === "company" ? null : task.companyName);
  const dueHead = tab === "done" ? t("table.done") : tab === "dismissed" ? t("table.dismissed") : t("table.due");

  const pager = <Pager path="/tasks" param="page" page={page} pageSize={PAGE_SIZE} total={total} shown={tasks.length} />;

  return (
    <div className={cx("mx-auto w-full max-w-[1360px]", (view === "table" || view === "timeline") && "fit-view")}>
      <HeadBand composition="collection">
        <PageHeader
          title={t("title")}
          description={t("summary", { open: counts.open, overdue: counts.overdue })}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {/* The missed-call rescue's bell, where its tasks are (Day 4 PR 4, PROC-17). */}
              {user.role === "admin" ? (
                <NotificationRuleBell title={(await getTranslations("notificationRules"))("tasksTitle")} rules={[await notificationRule(db, "missed_call")]} />
              ) : null}
              <LinkButton href={exportHref} variant="ghost" className="fx-desktop-only" prefetch={false}>
                {t("exportCsv")}
              </LinkButton>
              <LinkButton href="/import?type=tasks" variant="secondary" className="fx-desktop-only">{t("importCsv")}</LinkButton>
              {/* Opens on arrival from the command menu's New task (`?new=1`; Corwin). */}
              <Popup variant="primary" size="default" icon={<Plus className="size-4" aria-hidden />} label={t("newTask")} title={t("newTask")} description={t("newTaskHint")} defaultOpen={params.new === "1"}>
                <LogTaskForm className="space-y-3 rounded-none border-0 bg-transparent p-0" />
              </Popup>
            </div>
          }
        />
      </HeadBand>
      {/* Saved views as tabs above the list (Corwin). */}
      <SavedViews list="tasks" />

      <ListFilterBar
        search={{ label: t("searchPlaceholder"), value: query }}
        trailing={
          <>
            {/* The Options menu on every list (Corwin); a task has no fields of its own to arrange. */}
            <ListOptions
              admin={false}
              path="/tasks"
              modes={[
                { value: "table", label: "Table" },
                { value: "cards", label: "Cards" },
                { value: "calendar", label: "Calendar" },
                ...(dated ? [{ value: "timeline", label: tw("timeline") }] : []),
              ]}
              view={view}
            />
            <ViewSwitch path="/tasks" params={params} view={view} modes={listModes} labels={{ timeline: tw("timeline") }} />
          </>
        }
        carry={["status", "due", ...CALENDAR_PARAMS]}
      >
        <FilterMenu
          facets={[
            {
              name: "owner",
              label: tl("table.owner"),
              anyLabel: t("filters.allOwners"),
              // A leaver stays out of the picker, but the one being filtered on
              // stays selectable, or the link somebody was sent blanks itself.
              options: [
                { value: "unassigned", label: tc("unassigned"), hint: ownerHint(null) },
                ...users
                  .filter((u) => !u.disabledAt || u.id === ownerParam)
                  .map((u) => ({ value: u.id, label: u.name, avatar: true, hint: ownerHint(u.id) })),
              ],
            },
            {
              name: "kind",
              label: t("filters.type"),
              anyLabel: t("filters.anyKind"),
              options: TASK_KINDS.map((k) => ({ value: k, label: t(`filters.kind.${k}`) })),
            },
            {
              name: "sla",
              label: t("sla"),
              anyLabel: t("filters.anySla"),
              options: TASK_SLA_FILTERS.map((k) => ({ value: k, label: t(`filters.sla.${k}`) })),
            },
          ]}
          defaultValue={{ owner: ownerParam ?? "", kind: kind ?? "", sla: sla ?? "" }}
          submitOnChange
          label={tc("filter")}
          clearLabel={tc("clearFilters")}
        />
      </ListFilterBar>

      <SegmentedLinks
        label={t("title")}
        variant="underline"
        current="page"
        value={tab}
        href={tabHref}
        options={(["open", "overdue", "today", "upcoming", "none", "done", "dismissed"] as const).map((value) => ({
          value,
          label: (
            <span className="inline-flex items-center gap-2">
              {t(`tabs.${value}`)}
              <span className={cx("text-xs font-normal tabular-nums", value === "overdue" && counts.overdue > 0 ? "text-danger-700" : "text-muted-foreground")}>
                {counts[value].toLocaleString("en-GB")}
              </span>
            </span>
          ),
        }))}
      />
      <div className="min-h-3 py-1.5 text-xs text-muted-foreground">
        {/* The split the Next 7 days and Later tiles used to show. */}
        {tab === "upcoming" ? t("upcomingSplit", { week: byWindow.week, later: byWindow.later }) : null}
      </div>

      {calendar ? (
        <RecordCalendar
          list="tasks"
          {...calendarProps(calendar)}
          capped={tasks.length >= CALENDAR_CAP ? CALENDAR_CAP : null}
          chips={tasks.map((task) => {
            const owner = task.ownerId ? people.get(task.ownerId) : undefined;
            return {
              id: task.id,
              href: `/tasks/${task.id}`,
              title: task.title,
              day: recordDay(fieldValue(calendar.field, task)) ?? "",
              face: owner ? { name: owner.name, image: personAvatar(null, owner.email) } : null,
              // Done green, dismissed grey, overdue red, as the list's badges say.
              hue: task.completedAt ? "green" : task.dismissedAt ? "gray" : task.dueAt && task.dueAt < now ? "red" : null,
              // A first-response task is due when the SLA says (`updateTask`).
              movable: task.slaKind !== "first_response",
            };
          })}
        />
      ) : tasks.length === 0 && total > 0 ? (
        <PagePastEnd href={listHref()} />
      ) : tasks.length === 0 ? (
        filtered ? (
          <EmptyState
            filtered
            title={tc("noMatches")}
            hint={t("noMatchesHint", { filters: activeFilters.join(", ") })}
            action={<LinkButton href={hrefWith("/tasks", { ...TAB_QUERY[tab], view: view === "table" ? undefined : view })}>{tc("clearFilters")}</LinkButton>}
          />
        ) : (
          <EmptyState fox="curl" title={t(`tabsEmpty.${tab}`)} hint={tab === "open" ? t("emptyHint") : undefined} />
        )
      ) : view === "cards" ? (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {tasks.map((task) => {
            const kindKey = taskKind(task);
            return (
              <li key={task.id} className="fx-card fx-card-link row-host flex h-full flex-col gap-3 p-4">
                <div className="flex min-w-0 items-start gap-3">
                  <TaskKindIcon kind={kindKey} label={t(`kinds.${kindKey}`)} />
                  <div className="min-w-0 flex-1">
                    <Link href={`/tasks/${task.id}`} className="row-link line-clamp-2 font-semibold text-foreground hover:text-accent-700">
                      {task.title}
                    </Link>
                    <div className="mt-1 truncate text-xs text-muted-foreground">{subject(task)}</div>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">{kindLine(task)}</p>
                  </div>
                  {tick(task)}
                </div>
                {rebook(task) ? <div className="flex items-center">{rebook(task)}</div> : null}
                <div className="mt-auto flex items-center justify-between gap-3 border-t border-border/60 pt-3 text-xs">
                  {dueOf(task)}
                  {ownerOf(task)}
                </div>
              </li>
            );
          })}
        </ul>
      ) : view === "timeline" ? (
        // The same page of tasks, by the date the table's date column shows, in its words. The table sorts by status
        // and due, so the timeline takes a copy ordered by that date, latest first; a due date still to come reads as
        // ahead. In the table's frame, scrolling inside it with the pager at its foot, as the table does.
        <div className="fx-table-card">
          <div className="min-h-0 flex-auto overflow-y-auto px-5 py-4">
            <ReaderTimeline
              order="descending"
              groupBy="day"
              timeZone={displayTimeZone()}
              // The table names no zone either; its times are the instance's, as these are.
              zone={false}
              aria-label={t("title")}
              words={{ today: tw("today"), yesterday: tw("yesterday") }}
              events={[...tasks]
                .sort((a, b) => shownAt(b)!.getTime() - shownAt(a)!.getTime())
                .map((task) => {
                  const at = shownAt(task)!;
                  return {
                    key: task.id,
                    at,
                    when: dueOf(task),
                    ahead: !task.completedAt && !task.dismissedAt && at > now ? true : undefined,
                    tone: task.completedAt ? "success" : "neutral",
                    title: (
                      <Link
                        href={`/tasks/${task.id}`}
                        className={cx("font-medium hover:text-accent-700", task.completedAt || task.dismissedAt ? "text-muted-foreground" : "text-foreground")}
                      >
                        {task.title}
                      </Link>
                    ),
                    children: (
                      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        {tick(task)}
                        <span>{kindLine(task)}</span>
                        {subject(task)}
                        {ownerOf(task)}
                        {rebook(task)}
                      </span>
                    ),
                  };
                })}
            />
          </div>
          <div className="fx-table-foot">{pager}</div>
        </div>
      ) : (
        // Every second line is `fx-cell-sub`, in rows of one height whatever
        // the task carries (an empty one takes no room); the notes, the history
        // and the call are on the task's own page.
        <Table className="fx-table-stack table-fixed" footer={pager}>
          <thead>
            <tr>
              <Th className="w-12">
                <span className="sr-only">{t("markDone")}</span>
              </Th>
              {/* Below 900 Owner drops out (fx-col-secondary) and its 15% went to the tick column; the task takes what is left there instead. */}
              <Th className="w-[38%] max-[899px]:w-auto">{t("table.task")}</Th>
              <Th className="w-[22%]">{t("table.for")}</Th>
              <Th className="w-[22%]">{dueHead}</Th>
              <Th className="fx-col-secondary w-[15%]">{tl("table.owner")}</Th>
            </tr>
          </thead>
          <tbody>
            {tasks.map((task) => {
              const kindKey = taskKind(task);
              return (
                <tr key={task.id}>
                  <Td className="fx-cell-end">{tick(task)}</Td>
                  <Td className="fx-cell-primary">
                    <span className="flex min-w-0 items-center gap-3">
                      <TaskKindIcon kind={kindKey} label={t(`kinds.${kindKey}`)} />
                      <span className="min-w-0 flex-1">
                        <span className="flex min-w-0 items-center gap-2">
                          <Link
                            href={`/tasks/${task.id}`}
                            className={cx("row-link min-w-0 truncate font-medium hover:text-accent-700", task.completedAt || task.dismissedAt ? "text-muted-foreground" : "text-foreground")}
                          >
                            {task.title}
                          </Link>
                          {rebook(task)}
                        </span>
                        <span className="fx-cell-sub block text-xs text-muted-foreground max-sm:hidden">{kindLine(task)}</span>
                      </span>
                    </span>
                  </Td>
                  <Td>
                    {subject(task)}
                    <span className="fx-cell-sub block text-xs text-muted-foreground max-sm:hidden">{subjectLine(task)}</span>
                  </Td>
                  <Td className="text-xs">{dueOf(task)}</Td>
                  <Td className="fx-col-secondary">{ownerOf(task)}</Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}

      {view === "cards" || (!calendar && tasks.length === 0 && total > 0) ? <div className="mt-4">{pager}</div> : null}
    </div>
  );
}
