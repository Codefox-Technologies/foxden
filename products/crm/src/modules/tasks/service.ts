import { and, asc, desc, eq, gt, gte, ilike, inArray, isNotNull, isNull, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { firstResponseDueAt, businessWallClock, businessDayBounds } from "@/common/business-days";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { features } from "@/config/env";
import { activities, auditEvents, calls, companies, contacts, deals, discoveryMeetings, leads, partners, tasks, users } from "@/db/schema";
import { recordActivity, trackEvent, writeAudit } from "@/modules/activities/service";
import { enqueueJob } from "@/modules/jobs/service";
import { notifyUsers } from "@/modules/notifications/service";
import { companyLogo } from "@/modules/brand-kit/logo";
import { DEFAULT_LEAD_NOUN, renameLead, type LeadNoun } from "@/modules/leads/noun";
import { STAGE_KEY } from "@/modules/leads/stage-roles";
import { getSettings } from "@/modules/settings/registry";
import { catalogue } from "@/common/catalogue";

export type Task = typeof tasks.$inferSelect;

/** Outreach type a human picks when logging a task (null = system/SLA task). */
export type TaskKind = "call" | "email";

interface CreateTaskInput {
  title: string;
  body?: string | null;
  contactId?: string | null;
  dealId?: string | null;
  partnerId?: string | null;
  /** The missed inbound call this task chases back (play C1). */
  callId?: string | null;
  subjectType?: "contact" | "deal" | "company" | null;
  subjectId?: string | null;
  ownerId?: string | null;
  createdBy?: string | null;
  dueAt?: Date | null;
  kind?: TaskKind | null;
  /** Which clock or play owns this task. Plain text in the column. */
  slaKind?: TaskSlaKind | null;
}

export async function createTask(tx: DbOrTx, input: CreateTaskInput): Promise<string> {
  const id = newId("tsk");
  await tx.insert(tasks).values({
    id,
    title: input.title,
    body: input.body ?? null,
    subjectType:
      input.subjectType ?? (input.dealId ? "deal" : input.contactId ? "contact" : null),
    subjectId: input.subjectId ?? input.dealId ?? input.contactId ?? null,
    contactId: input.contactId ?? null,
    dealId: input.dealId ?? null,
    partnerId: input.partnerId ?? null,
    callId: input.callId ?? null,
    ownerId: input.ownerId ?? null,
    createdBy: input.createdBy ?? null,
    dueAt: input.dueAt ?? null,
    kind: input.kind ?? null,
    slaKind: input.slaKind ?? null,
  });
  return id;
}

/**
 * SLA task for a new inbound lead: due the close of the team's reply window
 * (`first_response_business_days`, one business day unless changed, PROC-03)
 * on the business clock, and its title and body say the window. The body
 * used to credit the promise to "the website", which was Codefox's own pledge,
 * on leads typed in by hand or created over MCP too. Attaches to the lead's
 * contact; `dealId` is optional (a lead has no deal until it's qualified — the
 * task chases the un-qualified inbound lead).
 */
export async function createFirstResponseTask(
  tx: DbOrTx,
  input: {
    contactId: string;
    dealId?: string | null;
    ownerId?: string | null;
    receivedAt?: Date;
    /** This instance's word for a lead; `createInboundLead` has already read it. */
    leadNoun?: LeadNoun;
  },
): Promise<string> {
  const { firstResponseBusinessDays: days } = await getSettings(tx);
  const dueAt = firstResponseDueAt(input.receivedAt ?? new Date(), undefined, days);
  const within = days === 1 ? "one business day" : `${days} business days`;
  return createTask(tx, {
    title: `First response: reply within ${within}`,
    body: renameLead(`Inbound lead SLA: reply within ${within}.`, input.leadNoun ?? DEFAULT_LEAD_NOUN),
    contactId: input.contactId,
    dealId: input.dealId ?? null,
    ownerId: input.ownerId ?? null,
    dueAt,
    slaKind: "first_response",
  });
}

export async function completeTask(
  tx: DbOrTx,
  taskId: string,
  /** Null when nobody did it by hand: booking the meeting a rebook task asked for closes it. */
  actorUserId: string | null,
  /** When it was done, for history brought in from elsewhere (a CSV's done tasks, FNC-528). */
  now: Date = new Date(),
): Promise<void> {
  const task = (await tx.select().from(tasks).where(eq(tasks.id, taskId)).limit(1))[0];
  if (!task || task.completedAt || task.dismissedAt) return;

  const changed = await tx.update(tasks).set({ completedAt: now }).where(and(eq(tasks.id, taskId),isNull(tasks.completedAt),isNull(tasks.dismissedAt))).returning({id:tasks.id});
  if(!changed.length) return;
  // The task page's history names who closed it; the timeline entry below only
  // exists for tasks on a record.
  await writeAudit(tx, { actorUserId, action: "task.completed", entityType: "task", entityId: taskId });

  // Only tasks that hang off a record the timeline can address get a timeline
  // entry. A task logged from a partner carries `partnerId` alone, and
  // `subject_type` has no `partner` member — the old fallback called it a
  // contact and passed the TASK's own id as the subject, which `recordActivity`
  // then coalesced into `activities.contact_id`. That column is a foreign key
  // into `contacts`, so completing a partner task raised 23503 and rolled the
  // `completed_at` write back with it: the checkbox did nothing, forever.
  const subjectId = task.subjectId ?? task.dealId ?? task.contactId;
  if (subjectId) {
    await recordActivity(tx, {
      kind: "task_done",
      subjectType: task.subjectType ?? (task.dealId ? "deal" : "contact"),
      subjectId,
      contactId: task.contactId,
      dealId: task.dealId,
      actorUserId,
      title: `Task completed: ${task.title}`,
      occurredAt: now,
    });
  }
  await trackEvent(tx, "task_completed", {
    contactId: task.contactId,
    dealId: task.dealId,
    payload: { slaKind: task.slaKind },
  });

  if (task.slaKind === "first_response" && task.dueAt) {
    const met = now <= task.dueAt;
    await trackEvent(tx, met ? "sla_met" : "sla_breached", {
      contactId: task.contactId,
      dealId: task.dealId,
      payload: {
        dueAt: task.dueAt.toISOString(),
        completedAt: now.toISOString(),
        responseMs: now.getTime() - task.createdAt.getTime(),
      },
    });
  }
}

/** Removing a follow-up is reversible and never inflates the Tasks done metric. */
export async function dismissTask(tx: DbOrTx, taskId: string, actorUserId: string | null): Promise<boolean> {
  const written = await tx.update(tasks).set({ dismissedAt: new Date() })
    .where(and(eq(tasks.id,taskId),isNull(tasks.completedAt),isNull(tasks.dismissedAt))).returning({id:tasks.id});
  if(!written.length) return false;
  await writeAudit(tx,{actorUserId,action:"task.dismissed",entityType:"task",entityId:taskId,after:{dismissed:true}});
  return true;
}
export async function restoreTask(tx: DbOrTx, taskId: string, actorUserId: string | null): Promise<boolean> {
  const written = await tx.update(tasks).set({ dismissedAt:null })
    .where(and(eq(tasks.id,taskId),isNotNull(tasks.dismissedAt))).returning({id:tasks.id});
  if(!written.length) return false;
  await writeAudit(tx,{actorUserId,action:"task.restored",entityType:"task",entityId:taskId,after:{dismissed:false}});
  return true;
}

export async function reopenTask(tx: DbOrTx, taskId: string, actorUserId: string | null = null): Promise<boolean> {
  const written = await tx.update(tasks).set({ completedAt: null })
    .where(and(eq(tasks.id, taskId), isNotNull(tasks.completedAt))).returning({ id: tasks.id });
  if (!written.length) return false;
  await writeAudit(tx, { actorUserId, action: "task.reopened", entityType: "task", entityId: taskId });
  return true;
}

/** What the task page's Edit dialog and MCP `update_task` may change. */
interface TaskPatch {
  title?: string;
  body?: string | null;
  dueAt?: Date | null;
  /** Null leaves it with nobody. */
  ownerId?: string | null;
}

/** An owner must be an active user: a new task and a reassigned one refuse the same way. */
export const NO_ACTIVE_OWNER = "No active user has that id. list_users gives the ids.";

/** The active user's name, or null for an unknown or disabled id. */
export async function activeOwnerName(tx: DbOrTx, userId: string): Promise<string | null> {
  const [person] = await tx.select({ name: users.name }).from(users)
    .where(and(eq(users.id, userId), isNull(users.disabledAt))).limit(1);
  return person ? person.name : null;
}

/**
 * Change a task's title, notes, due date or owner, with one audit row naming
 * what moved. A first-response task keeps its date: the SLA set it, and moving
 * it would move the measure (`sla_met` compares completion with `due_at`).
 */
export async function updateTask(
  tx: DbOrTx,
  taskId: string,
  patch: TaskPatch,
  actorUserId: string | null,
): Promise<{ ok: true; changed: string[] } | { ok: false; error: string }> {
  const task = (await tx.select().from(tasks).where(eq(tasks.id, taskId)).limit(1))[0];
  if (!task) return { ok: false, error: "Task not found." };
  const next: Partial<Task> = {};
  if (patch.title !== undefined && patch.title.trim() !== task.title) {
    if (!patch.title.trim()) return { ok: false, error: "A task needs a title." };
    next.title = patch.title.trim();
  }
  if (patch.body !== undefined && (patch.body?.trim() || null) !== task.body) next.body = patch.body?.trim() || null;
  if (patch.ownerId !== undefined && (patch.ownerId || null) !== task.ownerId) {
    const ownerId = patch.ownerId || null;
    if (ownerId && (await activeOwnerName(tx, ownerId)) === null) return { ok: false, error: NO_ACTIVE_OWNER };
    next.ownerId = ownerId;
  }
  if (patch.dueAt !== undefined && (patch.dueAt?.getTime() ?? null) !== (task.dueAt?.getTime() ?? null)) {
    if (task.slaKind === "first_response") {
      return { ok: false, error: "A first-response task is due when the SLA says, so its date stays." };
    }
    if (patch.dueAt && Number.isNaN(patch.dueAt.getTime())) return { ok: false, error: "Enter a valid due date and time." };
    next.dueAt = patch.dueAt;
  }
  const changed = Object.keys(next) as Array<keyof TaskPatch>;
  if (!changed.length) return { ok: true, changed: [] };
  // ponytail: a new date earns its own reminders and its own overdue alert;
  // both fire once per task, so the marks of the old date are cleared.
  const reset = "dueAt" in next ? { remindersSent: [] as string[], escalatedAt: null } : {};
  await tx.update(tasks).set({ ...next, ...reset }).where(eq(tasks.id, taskId));
  await writeAudit(tx, {
    actorUserId,
    action: "task.updated",
    entityType: "task",
    entityId: taskId,
    before: Object.fromEntries(changed.map((key) => [key, task[key]])),
    after: Object.fromEntries(changed.map((key) => [key, next[key]])),
  });
  return { ok: true, changed };
}

export interface TaskWithRefs extends Task {
  contactAvatarUrl?: string | null;
  callStartedAt?: Date | null;
  companyId?: string | null;
  companyLogoUrl?: string | null;
  contactName: string | null;
  dealTitle: string | null;
  companyName: string | null;
  partnerName: string | null;
  ownerName: string | null;
  /** The counterparty number of the missed call this task chases (play C1). */
  callNumber: string | null;
}

/**
 * Which clock or play owns a task, plus the "no SLA" bucket the list can filter
 * to. `nurture` is a lead's "Come back to this lead" task, which booking it
 * back closes: a date the rep chose, not a reply promised to a customer.
 */
export type TaskSlaKind = "first_response" | "rebook" | "kickoff" | "nurture";
export const TASK_SLA_KINDS: TaskSlaKind[] = ["first_response", "rebook", "kickoff", "nurture"];

/**
 * How far away a task is due — the window the /tasks tiles filter by.
 *
 * `today` and `week` are business-zone calendar bounds, not "now + 24h": the
 * question a rep asks is "what lands before I go home", which a rolling window
 * answers wrongly twice a day.
 */
const TASK_DUE_WINDOWS = ["overdue", "today", "week", "later", "none"] as const;
type TaskDueWindow = (typeof TASK_DUE_WINDOWS)[number];
/** The windows a list may filter by: the five, and `upcoming`, which is `week` and `later` together (the Upcoming tab). */
export const TASK_DUE_FILTERS = [...TASK_DUE_WINDOWS, "upcoming"] as const;
type TaskDueFilter = (typeof TASK_DUE_FILTERS)[number];
/** Which tasks a list shows: open ones (or only the overdue), done ones, or the dismissed. */
export const TASK_STATUSES = ["open", "overdue", "done", "dismissed"] as const;
type TaskStatus = (typeof TASK_STATUSES)[number];

/**
 * What the task list's filter bar offers, here rather than on the page, because
 * the CSV export has to read exactly the same set. It did not: the route
 * understood `sla=first_response` alone, so every other filter on screen was
 * silently dropped and the export was a different list under the name of the
 * one being looked at.
 */
export const TASK_SLA_FILTERS = [...TASK_SLA_KINDS, "response", "none"] as const;
/**
 * `response` is the two clocks that are a reply promised to a customer —
 * first response and rebook — without kickoff, which is delivery's work. It is
 * a filter and not a kind because it is what "Overdue SLA" on My Week has
 * always counted: that tile linked to `sla=first_response`, so any overdue
 * rebook made the figure bigger than the list it opened.
 */
const RESPONSE_SLA_KINDS: TaskSlaKind[] = ["first_response", "rebook"];
export const TASK_KINDS = ["call", "email"] as const;

/**
 * The SQL bounds of each window, from one `now`.
 *
 * `week` is the seven days after today rather than "the rest of this calendar
 * week", so the tile means the same thing on a Friday as on a Monday. The
 * windows are mutually exclusive and cover every open task, which is what lets
 * the four counts be read as a breakdown of the bucket.
 */
function dueWindowBounds(now: Date) {
  const today = businessDayBounds(now);
  const weekEnd = businessDayBounds(new Date(now.getTime() + 7 * 86_400_000)).end;
  return { todayEnd: today.end, weekEnd };
}

function dueWindowCondition(window: TaskDueFilter, now: Date) {
  const { todayEnd, weekEnd } = dueWindowBounds(now);
  switch (window) {
    case "upcoming":
      return gte(tasks.dueAt, todayEnd);
    case "overdue":
      return and(isNotNull(tasks.dueAt), lt(tasks.dueAt, now))!;
    case "today":
      return and(gte(tasks.dueAt, now), lt(tasks.dueAt, todayEnd))!;
    case "week":
      return and(gte(tasks.dueAt, todayEnd), lt(tasks.dueAt, weekEnd))!;
    case "later":
      return gte(tasks.dueAt, weekEnd);
    case "none":
      return isNull(tasks.dueAt);
  }
}

/** What the task list's bar narrows by. Each is SQL over `tasks` alone, so the counts beside the list need no joins. */
interface TaskListFilters {
  ownerId?: string;
  /** Legacy opt-in to include unassigned work alongside a named owner. */
  includeUnassigned?: boolean;
  followupsOnly?: boolean;
  /** One of the three SLA plays, `response` for the two customer-reply ones, or `none`. */
  slaKind?: TaskSlaKind | "response" | "none";
  /** `call` or `email` — what the task asks somebody to do. */
  kind?: TaskKind;
  /** Words in the title, or the name of the person, opportunity or company it is for. */
  query?: string;
}

function ownerCondition(filters: TaskListFilters) {
  return filters.ownerId === "unassigned"
    ? isNull(tasks.ownerId)
    : filters.ownerId
      ? filters.includeUnassigned
        ? or(eq(tasks.ownerId, filters.ownerId), isNull(tasks.ownerId))!
        : eq(tasks.ownerId, filters.ownerId)
      : null;
}

function taskFilterConditions(filters: TaskListFilters) {
  const conditions = [];
  if (filters.followupsOnly) conditions.push(sql`(${tasks.callId} IS NOT NULL OR (${tasks.slaKind} IS DISTINCT FROM 'first_response' AND ${tasks.slaKind} IS DISTINCT FROM 'kickoff'))`);
  // `none` is a real choice, not the absence of one: a task under no SLA clock
  // is most of the backlog and was unreachable while this only took a kind.
  if (filters.slaKind)
    conditions.push(
      filters.slaKind === "none"
        ? isNull(tasks.slaKind)
        : filters.slaKind === "response"
          ? inArray(tasks.slaKind, RESPONSE_SLA_KINDS)
          : eq(tasks.slaKind, filters.slaKind),
    );
  if (filters.kind) conditions.push(eq(tasks.kind, filters.kind));
  const words = filters.query?.trim();
  if (words) {
    const q = `%${words}%`;
    conditions.push(
      or(
        ilike(tasks.title, q),
        sql`exists (select 1 from ${contacts} where ${contacts.id} = ${tasks.contactId} and (${contacts.firstName} || ' ' || coalesce(${contacts.lastName}, '')) ilike ${q})`,
        sql`exists (select 1 from ${deals} where ${deals.id} = ${tasks.dealId} and ${deals.title} ilike ${q})`,
        sql`exists (select 1 from ${companies} where ${companies.name} ilike ${q} and ${companies.id} in (
          ${tasks.subjectId},
          (select ${deals.companyId} from ${deals} where ${deals.id} = ${tasks.dealId}),
          (select ${contacts.companyId} from ${contacts} where ${contacts.id} = ${tasks.contactId})))`,
      )!,
    );
  }
  return conditions;
}

export async function listOpenTasks(
  db: DbOrTx,
  filters: TaskListFilters & {
    /** Include cached company images for visual lists, never bulk exports. */
    includeIdentity?: boolean;
    status?: TaskStatus;
    /** How far out the task is due. Drives the tiles above the list. */
    due?: TaskDueFilter;
    limit?: number;
    /** Rows to skip — /tasks pages with this rather than raising the cap. */
    offset?: number;
    /** The calendar (Corwin): only the tasks whose date falls on the days drawn (`calendar/service.ts`). */
    within?: SQL;
  } = {},
): Promise<{
  rows: TaskWithRefs[];
  total: number;
  overdue: number;
  /** Open tasks per due window, ignoring `due` itself, so the tiles stay legible from inside one. */
  byWindow: Record<TaskDueWindow, number>;
  /** Open tasks per owner (null = unassigned), ignoring `ownerId` for the same reason. */
  byOwner: Array<{ ownerId: string | null; ownerName: string | null; open: number; overdue: number }>;
}> {
  const now = new Date();
  const status = filters.status ?? "open";
  // A dismissed task was never completed (`dismissTask` refuses a done one).
  const conditions = status === "dismissed"
    ? [isNotNull(tasks.dismissedAt)]
    : [isNull(tasks.dismissedAt), status === "done" ? isNotNull(tasks.completedAt) : isNull(tasks.completedAt)];
  if (status === "overdue") conditions.push(lt(tasks.dueAt, now));
  const owner = ownerCondition(filters);
  if (owner) conditions.push(owner);
  conditions.push(...taskFilterConditions(filters));
  const dueCondition = filters.due ? dueWindowCondition(filters.due, now) : null;
  if (dueCondition) conditions.push(dueCondition);
  if (filters.within) conditions.push(filters.within);

  // The tiles and the owner panel describe the bucket the reader is filtering
  // WITHIN, so each drops the one filter it is offering. Counting them under
  // their own filter would make every tile but the selected one read zero —
  // which is exactly the shape that makes a filter strip useless.
  const windowBase = conditions.filter((c) => c !== dueCondition);
  const ownerBase = conditions.filter((c) => c !== owner);
  const { todayEnd, weekEnd } = dueWindowBounds(now);

  // The header numbers come from the DB, not from `rows.length` — a capped page
  // counting itself is how /leads ended up printing 200 over a bucket of 312.
  // The conditions only touch `tasks`, so the count needs none of the joins.
  const [rows, [totals], [windows], owners] = await Promise.all([
    db
      .select({
        task: tasks,
        contactFirstName: contacts.firstName,
        contactLastName: contacts.lastName,
        contactAvatarUrl: contacts.avatarUrl,
        companyId: companies.id,
        companyBrandKit: filters.includeIdentity ? companies.brandKit : sql<null>`NULL`,
        dealTitle: deals.title,
        companyName: companies.name,
        partnerName: partners.name,
        ownerName: users.name,
        callNumber: calls.externalNumber,
        callStartedAt: calls.startedAt,
      })
      .from(tasks)
      .leftJoin(contacts, eq(contacts.id, tasks.contactId))
      .leftJoin(calls, eq(calls.id, tasks.callId))
      .leftJoin(deals, eq(deals.id, tasks.dealId))
      .leftJoin(
        companies,
        eq(companies.id, sql`CASE WHEN ${tasks.subjectType} = 'company' THEN ${tasks.subjectId} ELSE COALESCE(${deals.companyId}, ${contacts.companyId}) END`),
      )
      .leftJoin(partners, eq(partners.id, tasks.partnerId))
      .leftJoin(users, eq(users.id, tasks.ownerId))
      .where(and(...conditions))
      // `id` last so the page order is total. Ties are the rule here, not the
      // exception: `firstResponseDueAt` snaps every SLA task to close of business, so
      // a day's leads all carry the identical `due_at` — and OFFSET over a
      // partial order can serve a tied task on two pages and another on none.
      // What was done or dismissed reads newest first; the work to do, soonest first.
      .orderBy(
        status === "done" ? desc(tasks.completedAt) : status === "dismissed" ? desc(tasks.dismissedAt) : asc(tasks.dueAt),
        desc(tasks.id),
      )
      .limit(filters.limit ?? 200)
      .offset(filters.offset ?? 0),
    db
      .select({
        total: sql<number>`count(*)::int`,
        // The DB clock, not the app's, was the only one in this function: the
        // header's overdue count and the Overdue tile below it count the same
        // rows off two different `now`s, and a task due on the boundary lands
        // in one and not the other. `now` as an ISO string, not the Date —
        // drizzle hands a raw `sql` parameter to postgres.js untyped, which
        // serialises a Date as text and throws.
        overdue: sql<number>`count(*) filter (where ${tasks.completedAt} is null and ${tasks.dueAt} < ${now.toISOString()}::timestamptz)::int`,
      })
      .from(tasks)
      .where(and(...conditions)),
    db
      .select({
        overdue: sql<number>`count(*) filter (where ${tasks.dueAt} is not null and ${tasks.dueAt} < ${now.toISOString()}::timestamptz)::int`,
        today: sql<number>`count(*) filter (where ${tasks.dueAt} >= ${now.toISOString()}::timestamptz and ${tasks.dueAt} < ${todayEnd.toISOString()}::timestamptz)::int`,
        week: sql<number>`count(*) filter (where ${tasks.dueAt} >= ${todayEnd.toISOString()}::timestamptz and ${tasks.dueAt} < ${weekEnd.toISOString()}::timestamptz)::int`,
        later: sql<number>`count(*) filter (where ${tasks.dueAt} >= ${weekEnd.toISOString()}::timestamptz)::int`,
        none: sql<number>`count(*) filter (where ${tasks.dueAt} is null)::int`,
      })
      .from(tasks)
      .where(and(...windowBase)),
    db
      .select({
        ownerId: tasks.ownerId,
        ownerName: users.name,
        open: sql<number>`count(*)::int`,
        overdue: sql<number>`count(*) filter (where ${tasks.dueAt} is not null and ${tasks.dueAt} < ${now.toISOString()}::timestamptz)::int`,
      })
      .from(tasks)
      .leftJoin(users, eq(users.id, tasks.ownerId))
      .where(and(...ownerBase))
      .groupBy(tasks.ownerId, users.name),
  ]);

  return {
    rows: rows.map((r) => ({
      ...r.task,
      contactName: r.contactFirstName
        ? `${r.contactFirstName} ${r.contactLastName ?? ""}`.trim()
        : null,
      contactAvatarUrl: r.contactAvatarUrl,
      companyId: r.companyId,
      companyLogoUrl: companyLogo(r.companyBrandKit),
      dealTitle: r.dealTitle,
      companyName: r.companyName,
      partnerName: r.partnerName,
      ownerName: r.ownerName,
      callNumber: r.callNumber,
      callStartedAt: r.callStartedAt,
    })),
    total: totals?.total ?? 0,
    overdue: totals?.overdue ?? 0,
    byWindow: {
      overdue: windows?.overdue ?? 0,
      today: windows?.today ?? 0,
      week: windows?.week ?? 0,
      later: windows?.later ?? 0,
      none: windows?.none ?? 0,
    },
    byOwner: owners,
  };
}

/** The Tasks list's tabs: the open bucket, its due windows, then the done and the dismissed. */
export const TASK_TABS = ["open", "overdue", "today", "upcoming", "none", "done", "dismissed"] as const;
export type TaskTab = (typeof TASK_TABS)[number];

/**
 * How many tasks each tab would show under the bar's filters, in one pass over
 * `tasks`, so a tab says its count before it is pressed. The windows split the
 * open bucket with the same bounds `listOpenTasks` filters by.
 */
export async function countTaskTabs(db: DbOrTx, filters: TaskListFilters = {}): Promise<Record<TaskTab, number>> {
  const now = new Date().toISOString();
  const todayEnd = dueWindowBounds(new Date(now)).todayEnd.toISOString();
  const open = sql`${tasks.completedAt} is null and ${tasks.dismissedAt} is null`;
  const owner = ownerCondition(filters);
  const [row] = await db
    .select({
      open: sql<number>`count(*) filter (where ${open})::int`,
      overdue: sql<number>`count(*) filter (where ${open} and ${tasks.dueAt} < ${now}::timestamptz)::int`,
      today: sql<number>`count(*) filter (where ${open} and ${tasks.dueAt} >= ${now}::timestamptz and ${tasks.dueAt} < ${todayEnd}::timestamptz)::int`,
      upcoming: sql<number>`count(*) filter (where ${open} and ${tasks.dueAt} >= ${todayEnd}::timestamptz)::int`,
      none: sql<number>`count(*) filter (where ${open} and ${tasks.dueAt} is null)::int`,
      done: sql<number>`count(*) filter (where ${tasks.completedAt} is not null and ${tasks.dismissedAt} is null)::int`,
      dismissed: sql<number>`count(*) filter (where ${tasks.dismissedAt} is not null)::int`,
    })
    .from(tasks)
    .where(and(...(owner ? [owner] : []), ...taskFilterConditions(filters)));
  return { open: 0, overdue: 0, today: 0, upcoming: 0, none: 0, done: 0, dismissed: 0, ...row };
}

export async function tasksForSubject(
  db: DbOrTx,
  subject: { contactId?: string; dealId?: string; companyId?: string; partnerId?: string },
): Promise<TaskWithRefs[]> {
  const conditions: Array<ReturnType<typeof sql> | undefined> = [isNull(tasks.dismissedAt)];
  if (subject.dealId) conditions.push(eq(tasks.dealId, subject.dealId));
  else if (subject.contactId) conditions.push(eq(tasks.contactId, subject.contactId));
  else if (subject.partnerId) conditions.push(eq(tasks.partnerId, subject.partnerId));
  else if (subject.companyId) {
    // The company's own tasks and every one on its people and its
    // opportunities: the same reach as its activity (`timelineFor`).
    const companyId = subject.companyId;
    conditions.push(
      or(
        and(eq(tasks.subjectType, "company"), eq(tasks.subjectId, companyId)),
        inArray(tasks.contactId, db.select({ id: contacts.id }).from(contacts).where(eq(contacts.companyId, companyId))),
        inArray(tasks.dealId, db.select({ id: deals.id }).from(deals).where(eq(deals.companyId, companyId))),
      ),
    );
  } else return [];

  const rows = await db
    .select({
      task: tasks,
      ownerName: users.name,
      // Who or what each task is about, for a list that spans several (a company's).
      contactFirstName: contacts.firstName,
      contactLastName: contacts.lastName,
      dealTitle: deals.title,
    })
    .from(tasks)
    .leftJoin(users, eq(users.id, tasks.ownerId))
    .leftJoin(contacts, eq(contacts.id, tasks.contactId))
    .leftJoin(deals, eq(deals.id, tasks.dealId))
    .where(and(...conditions))
    .orderBy(asc(tasks.completedAt), asc(tasks.dueAt));

  return rows.map((r) => ({
    ...r.task,
    contactName: r.contactFirstName ? `${r.contactFirstName} ${r.contactLastName ?? ""}`.trim() : null,
    dealTitle: r.dealTitle,
    companyName: null,
    partnerName: null,
    // This list is already scoped to one record, so the subject link is never
    // drawn from it and the number would be decoration.
    callNumber: null,
    ownerName: r.ownerName,
  }));
}

interface ListTasksFilters {
  followupsOnly?: boolean;
  status?: "open" | "done";
  /** `call` or `email` — what the task asks somebody to do. */
  kind?: TaskKind;
  contactId?: string;
  dealId?: string;
  ownerId?: string;
  overdue?: boolean;
  dueBefore?: Date;
  dueAfter?: Date;
  limit?: number;
  offset?: number;
}

interface TaskRead {
  id: string;
  title: string;
  body: string | null;
  kind: TaskKind | null;
  dueAt: Date | null;
  status: "open" | "done";
  contactId: string | null;
  dealId: string | null;
  ownerId: string | null;
}

/**
 * Read/enumerate tasks (the MCP `list_tasks` surface) — the read path that was
 * missing, so tasks could be created and closed but never listed. Filter by
 * status / contact / deal / owner / due-date range, or `overdue` for open tasks
 * past due. `dueAt` is a real Date (→ ISO over MCP), so an overdue check is a
 * real check.
 */
export async function listTasks(db: DbOrTx, filters: ListTasksFilters = {}): Promise<TaskRead[]> {
  const conditions: Array<ReturnType<typeof sql> | undefined> = [isNull(tasks.dismissedAt)];
  if (filters.followupsOnly) conditions.push(sql`(${tasks.callId} IS NOT NULL OR (${tasks.slaKind} IS DISTINCT FROM 'first_response' AND ${tasks.slaKind} IS DISTINCT FROM 'kickoff'))`);
  if (filters.status === "open") conditions.push(isNull(tasks.completedAt));
  else if (filters.status === "done") conditions.push(isNotNull(tasks.completedAt));
  if (filters.overdue) {
    conditions.push(isNull(tasks.completedAt));
    conditions.push(lt(tasks.dueAt, new Date())); // null dueAt is not "overdue"
  }
  if (filters.kind) conditions.push(eq(tasks.kind, filters.kind));
  if (filters.contactId) conditions.push(eq(tasks.contactId, filters.contactId));
  if (filters.dealId) conditions.push(eq(tasks.dealId, filters.dealId));
  if (filters.ownerId) conditions.push(eq(tasks.ownerId, filters.ownerId));
  if (filters.dueAfter) conditions.push(gte(tasks.dueAt, filters.dueAfter));
  if (filters.dueBefore) conditions.push(lte(tasks.dueAt, filters.dueBefore));

  const rows = await db
    .select({
      id: tasks.id,
      title: tasks.title,
      body: tasks.body,
      kind: tasks.kind,
      dueAt: tasks.dueAt,
      completedAt: tasks.completedAt,
      contactId: tasks.contactId,
      dealId: tasks.dealId,
      ownerId: tasks.ownerId,
    })
    .from(tasks)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(asc(tasks.dueAt), asc(tasks.id))
    .limit(filters.limit ?? 200)
    .offset(filters.offset ?? 0);

  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    body: r.body,
    kind: (r.kind as TaskKind | null) ?? null,
    dueAt: r.dueAt,
    status: r.completedAt ? ("done" as const) : ("open" as const),
    contactId: r.contactId,
    dealId: r.dealId,
    ownerId: r.ownerId,
  }));
}

/** A task's state in one word: what its page and `get_task` say. */
type TaskState = "open" | "overdue" | "done" | "dismissed";

function taskState(task: Pick<Task, "completedAt" | "dismissedAt" | "dueAt">, now = new Date()): TaskState {
  return task.dismissedAt ? "dismissed" : task.completedAt ? "done" : task.dueAt && task.dueAt < now ? "overdue" : "open";
}

/** One line of a task's own history, oldest first. */
export interface TaskHistoryEntry {
  at: Date;
  action: "created" | "updated" | "completed" | "reopened" | "dismissed" | "restored" | "escalated" | "rebook_sent";
  actorName: string | null;
  /** For `updated`: each field that moved, from and to. */
  changes?: Record<string, { from: unknown; to: unknown }>;
}

/**
 * One task with what it is for and where it came from, for its page and MCP
 * `get_task`. The record is the one its page links to: the opportunity, the
 * partner, the person's lead while they have not become a contact (Contacts
 * only lists people with an opportunity), else the contact, else the company.
 * The history is the task's audit rows, filled in from its own timestamps for
 * whatever happened before those were written.
 */
export async function getTaskDetail(db: DbOrTx, taskId: string, options: { includeIdentity?: boolean } = {}) {
  const creators = alias(users, "task_creator");
  const [row] = await db
    .select({
      task: tasks,
      contactFirstName: contacts.firstName,
      contactLastName: contacts.lastName,
      contactEmail: contacts.email,
      contactAvatarUrl: contacts.avatarUrl,
      dealTitle: deals.title,
      companyId: companies.id,
      companyName: companies.name,
      companyBrandKit: options.includeIdentity ? companies.brandKit : sql<null>`NULL`,
      partnerName: partners.name,
      ownerName: users.name,
      ownerEmail: users.email,
      creatorName: creators.name,
    })
    .from(tasks)
    .leftJoin(contacts, eq(contacts.id, tasks.contactId))
    .leftJoin(deals, eq(deals.id, tasks.dealId))
    .leftJoin(
      companies,
      eq(companies.id, sql`CASE WHEN ${tasks.subjectType} = 'company' THEN ${tasks.subjectId} ELSE COALESCE(${deals.companyId}, ${contacts.companyId}) END`),
    )
    .leftJoin(partners, eq(partners.id, tasks.partnerId))
    .leftJoin(users, eq(users.id, tasks.ownerId))
    .leftJoin(creators, eq(creators.id, tasks.createdBy))
    .where(eq(tasks.id, taskId))
    .limit(1);
  if (!row) return null;
  const { task } = row;

  const [lead, call, origin, meeting, audit] = await Promise.all([
    task.contactId && !task.dealId
      ? db.select({ id: leads.id, status: leads.status }).from(leads)
          .where(eq(leads.contactId, task.contactId)).orderBy(desc(leads.createdAt)).limit(1).then((r) => r[0] ?? null)
      : null,
    task.callId
      ? db.select({
          id: calls.id,
          direction: calls.direction,
          externalNumber: calls.externalNumber,
          startedAt: calls.startedAt,
          talkTimeSec: calls.talkTimeSec,
          connected: calls.connected,
          outcome: calls.outcome,
          aiSummary: calls.aiSummary,
        }).from(calls).where(eq(calls.id, task.callId)).limit(1).then((r) => r[0] ?? null)
      : null,
    // The call, meeting or note logged with "add a follow-up" that raised this task.
    db.select({ id: activities.id, kind: activities.kind, title: activities.title, occurredAt: activities.occurredAt })
      .from(activities).where(eq(activities.followUpTaskId, task.id)).limit(1).then((r) => r[0] ?? null),
    // The discovery meeting whose miss raised this rebook.
    db.select({ id: discoveryMeetings.id, leadId: discoveryMeetings.leadId, scheduledAt: discoveryMeetings.scheduledAt, outcome: discoveryMeetings.outcome })
      .from(discoveryMeetings).where(eq(discoveryMeetings.rebookTaskId, task.id)).limit(1).then((r) => r[0] ?? null),
    db.select({ action: auditEvents.action, before: auditEvents.before, after: auditEvents.after, at: auditEvents.createdAt, actorName: users.name })
      .from(auditEvents).leftJoin(users, eq(users.id, auditEvents.actorUserId))
      .where(and(eq(auditEvents.entityType, "task"), eq(auditEvents.entityId, task.id)))
      .orderBy(asc(auditEvents.createdAt), asc(auditEvents.id)),
  ]);

  const contactName = row.contactFirstName ? `${row.contactFirstName} ${row.contactLastName ?? ""}`.trim() : null;
  const record =
    task.dealId ? { type: "deal" as const, id: task.dealId, name: row.dealTitle ?? "Opportunity" }
    : task.partnerId ? { type: "partner" as const, id: task.partnerId, name: row.partnerName ?? "Partner" }
    : task.contactId && lead && lead.status !== STAGE_KEY.converted ? { type: "lead" as const, id: lead.id, name: contactName ?? row.contactEmail ?? "Lead" }
    : task.contactId ? { type: "contact" as const, id: task.contactId, name: contactName ?? row.contactEmail ?? "Contact" }
    : task.subjectType === "company" && row.companyId ? { type: "company" as const, id: row.companyId, name: row.companyName ?? "Company" }
    : null;

  const history: TaskHistoryEntry[] = [{ at: task.createdAt, action: "created", actorName: row.creatorName }];
  for (const event of audit) {
    const action = event.action.replace(/^task\./, "") as TaskHistoryEntry["action"];
    history.push({
      at: event.at,
      action,
      actorName: event.actorName,
      ...(action === "updated"
        ? { changes: Object.fromEntries(Object.keys(event.after ?? {}).map((key) => [key, { from: event.before?.[key] ?? null, to: event.after?.[key] ?? null }])) }
        : {}),
    });
  }
  // Closed before the audit rows were written: the timestamp says when, not who.
  if (task.completedAt && !audit.some((e) => e.action === "task.completed")) history.push({ at: task.completedAt, action: "completed", actorName: null });
  if (task.dismissedAt && !audit.some((e) => e.action === "task.dismissed")) history.push({ at: task.dismissedAt, action: "dismissed", actorName: null });
  if (task.escalatedAt) history.push({ at: task.escalatedAt, action: "escalated", actorName: null });
  history.sort((a, b) => a.at.getTime() - b.at.getTime());

  return {
    task,
    state: taskState(task),
    owner: task.ownerId && row.ownerName ? { id: task.ownerId, name: row.ownerName, email: row.ownerEmail } : null,
    createdBy: task.createdBy && row.creatorName ? { id: task.createdBy, name: row.creatorName } : null,
    record,
    contact: task.contactId ? { id: task.contactId, name: contactName ?? row.contactEmail, avatarUrl: row.contactAvatarUrl } : null,
    company: row.companyId ? { id: row.companyId, name: row.companyName, logoUrl: companyLogo(row.companyBrandKit) } : null,
    call,
    origin,
    meeting,
    history,
  };
}

export type TaskDetail = NonNullable<Awaited<ReturnType<typeof getTaskDetail>>>;

/**
 * Overdue scan (worker, every few minutes): fires `task_overdue`
 * automation triggers exactly once per task via `escalated_at`.
 */
export async function scanOverdueTasks(tx: DbOrTx): Promise<number> {
  const overdue = await tx
    .select({ task: tasks, dealTitle: deals.title, firstName: contacts.firstName, lastName: contacts.lastName })
    .from(tasks)
    .leftJoin(deals, eq(deals.id, tasks.dealId))
    .leftJoin(contacts, eq(contacts.id, tasks.contactId))
    .where(
      and(isNull(tasks.completedAt), isNull(tasks.dismissedAt), isNull(tasks.escalatedAt), lt(tasks.dueAt, new Date())),
    )
    .limit(100);

  for (const { task, dealTitle, firstName, lastName } of overdue) {
    // Several first responses overdue at once read the same without whom each is for.
    const about = dealTitle ?? [firstName, lastName].filter(Boolean).join(" ");
    await tx.update(tasks).set({ escalatedAt: new Date() }).where(eq(tasks.id, task.id));
    await enqueueJob(
      tx,
      "automation.evaluate",
      {
        trigger: "task_overdue",
        taskId: task.id,
        contactId: task.contactId,
        dealId: task.dealId,
        ownerId: task.ownerId,
        slaKind: task.slaKind,
        taskTitle: about ? `${about}: ${task.title}` : task.title,
      },
      { idempotencyKey: `task-overdue:${task.id}` },
    );
  }
  return overdue.length;
}

/**
 * Deep-link a task's push to its subject's detail page (falls back to /tasks).
 *
 * Branch order matches `components/task-subject-link.tsx`, which is the same
 * decision rendered on /tasks and My Week — keeping them in step is the point.
 */
function taskUrl(task: {
  contactId: string | null;
  dealId: string | null;
  partnerId: string | null;
  subjectType: "contact" | "deal" | "company" | null;
  subjectId: string | null;
}): string {
  if (task.dealId) return `/deals/${task.dealId}`;
  // Same reasoning as `TaskSubjectLink`: tasks are core and partners is
  // optional, so a task filed against a partner outlives the module. A reminder
  // that opens the proxy's plain-text 404 is worse than one that opens the
  // task list.
  if (task.partnerId && features.module("partners")) return `/partners/${task.partnerId}`;
  if (task.contactId) return `/contacts/${task.contactId}`;
  // A company task carries its id in `subject_id`, not a column of its own —
  // without this branch its reminder dropped the rep on the unfiltered list.
  if (task.subjectType === "company" && task.subjectId) return `/companies/${task.subjectId}`;
  return "/tasks";
}

// Reminder windows, by how much time is left before the task is due. Bands are
// mutually exclusive (a task 40 min out only matches the 60-minute band), so with the
// per-task `reminders_sent` guard each window fires exactly once. The minutes before
// are the team's (`task_reminder_minutes`, INT-10, the configuration plan's Day 6;
// default 60 and 15, Bastian's cadence), and the one at the due time always follows.
export function reminderWindows(minutesBefore: readonly number[]): Array<{ label: string; loMin: number; hiMin: number; title: string }> {
  const before = [...minutesBefore].sort((a, b) => b - a);
  // The pop-ups' words are the catalogue's (INT-12, the configuration plan's Day 6).
  const t = catalogue("popups", { leadNoun: DEFAULT_LEAD_NOUN });
  return [
    // The label is what `reminders_sent` holds: 60 kept the name it had, so a task already reminded is not reminded again.
    ...before.map((hiMin, i) => ({
      label: hiMin === 60 ? "due_1h" : `due_${hiMin}m`,
      loMin: before[i + 1] ?? 0,
      hiMin,
      title: hiMin === 60 ? t("dueWithinHour") : hiMin % 60 === 0 ? t("dueWithinHours", { hours: hiMin / 60 }) : t("dueInMinutes", { minutes: hiMin }),
    })),
    // due_now is bounded BELOW too (a task reached its due time within the last
    // window), not just `dueAt <= now`. Without the lower edge, the first scan
    // after deploy would fire "due now" for the ENTIRE pre-existing overdue
    // backlog at once — reminders_sent backfills to '{}', so every old overdue
    // task would match. Long-overdue tasks are the /tasks list's and the morning
    // digest's job, not a pop-up's.
    // ponytail: -15m tolerates a couple of missed 5-min scans; a longer worker
    //   outage can skip a task's due_now (best-effort, like all web-push here).
    { label: "due_now", loMin: -15, hiMin: 0, title: t("dueNow") },
  ];
}

/**
 * Reminder scan (worker, every ~5 min): for each open, owned, due-dated task
 * that has just crossed into a reminder window, push a pop-up to its owner —
 * exactly once per window. The window mark and the push enqueue happen in the
 * same transaction as the caller, so a rollback reverts both. Single-fire is
 * guaranteed by the guarded `UPDATE ... RETURNING`: concurrent workers serialize
 * on the row lock and only the one that actually appends the label notifies.
 */
export async function scanTaskReminders(tx: DbOrTx): Promise<number> {
  const now = Date.now();
  let pushed = 0;

  for (const win of reminderWindows((await getSettings(tx)).taskReminderMinutes)) {
    const conds = [
      isNull(tasks.completedAt), isNull(tasks.dismissedAt),
      isNotNull(tasks.ownerId),
      isNotNull(tasks.dueAt),
      sql`NOT (${win.label} = ANY(${tasks.remindersSent}))`,
      gt(tasks.dueAt, new Date(now + win.loMin * 60_000)),
      lte(tasks.dueAt, new Date(now + win.hiMin * 60_000)),
    ];

    const marked = await tx
      .update(tasks)
      .set({ remindersSent: sql`array_append(${tasks.remindersSent}, ${win.label})` })
      .where(and(...conds))
      .returning({
        id: tasks.id,
        title: tasks.title,
        ownerId: tasks.ownerId,
        contactId: tasks.contactId,
        dealId: tasks.dealId,
        partnerId: tasks.partnerId,
        subjectType: tasks.subjectType,
        subjectId: tasks.subjectId,
      });

    for (const task of marked) {
      await notifyUsers(tx, [task.ownerId!], {
        title: win.title,
        body: task.title,
        url: taskUrl(task),
      });
      pushed += 1;
    }
  }

  return pushed;
}

/**
 * Morning digest (worker, once daily, an hour before the working day starts —
 * `morningDigestClock`): one pop-up per owner summarising the tasks they have
 * due today. `dateStr` (YYYY-MM-DD, business zone) comes from the scheduled job
 * and bounds "today"; the job's daily idempotency key keeps it to one run.
 * Returns how many owners were notified.
 */
export async function sendTaskDigest(tx: DbOrTx, dateStr: string): Promise<number> {
  // Not dayStart + 24h: a calendar day is 23 or 25 hours across a DST change,
  // and a digest that ends an hour early silently drops the last hour's tasks.
  const { start: dayStart, end: dayEnd } = businessDayBounds(businessWallClock(dateStr, "12:00"));

  const due = await tx
    .select({ ownerId: tasks.ownerId, title: tasks.title })
    .from(tasks)
    .where(
      and(
        isNull(tasks.completedAt), isNull(tasks.dismissedAt),
        isNotNull(tasks.ownerId),
        gte(tasks.dueAt, dayStart),
        lt(tasks.dueAt, dayEnd),
      ),
    )
    .orderBy(asc(tasks.dueAt));

  const byOwner = new Map<string, { count: number; first: string }>();
  for (const row of due) {
    const existing = byOwner.get(row.ownerId!);
    if (existing) existing.count += 1;
    else byOwner.set(row.ownerId!, { count: 1, first: row.title });
  }

  const t = catalogue("popups", { leadNoun: DEFAULT_LEAD_NOUN });
  for (const [ownerId, info] of byOwner) {
    const more = info.count - 1;
    await notifyUsers(tx, [ownerId], {
      title: t("digestTitle", { count: info.count }),
      body: more > 0 ? t("digestMore", { first: info.first, more }) : info.first,
      url: `/tasks?status=open&owner=${ownerId}`,
    });
  }

  return byOwner.size;
}
