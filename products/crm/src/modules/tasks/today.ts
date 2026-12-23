import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { agreedSubject, callSubject, readAgreedSubject, roomQuestionSubject, type TodayAsk, type TodayEntry, type TodayTick, type TodayTicked, TODAY_MAX } from "@codefox/shared/contracts/today.ts";
import type { Db, DbOrTx } from "@/db/client";
import { activities, calls, tasks } from "@/db/schema";
import { arcticDisplayUrl } from "@/lib/arctic-display";
import { itemKeys } from "@/modules/meetings/agreed";
import { readerOf } from "@/modules/suite-read/person";
import { completeTask, listOpenTasks, reopenTask, type Task } from "./service";

/**
 * Everyone in Fennec may open any task, so owning it is the whole rule; somebody switched off here has
 * none.
 */
export async function tasksToday(db: DbOrTx, { user, day }: TodayAsk): Promise<{ items: TodayEntry[]; left: number }> {
  const reader = await readerOf(user);
  if (!reader) return { items: [], left: 0 };
  const { rows, total } = await listOpenTasks(db, { ownerId: reader.userId, within: lt(tasks.dueAt, day.end), limit: TODAY_MAX });
  const subjects = await subjectsOf(db, rows);
  return {
    items: rows.map((task) => ({
      id: task.id,
      kind: "task",
      title: task.title,
      detail: task.dealTitle ?? task.contactName ?? task.companyName ?? task.partnerName ?? task.callNumber,
      at: null,
      due: task.dueAt!.toISOString(),
      href: `/tasks/${task.id}`,
      of: subjects.get(task.id),
      can: ["done"],
    })),
    left: total - rows.length,
  };
}

/**
 * As the Tasks list's own button does. Only a task that is theirs: one a colleague has since been given,
 * or that was dismissed, is refused.
 */
export async function tickTask(db: Db, tick: TodayTick): Promise<TodayTicked | null> {
  const reader = await readerOf(tick.user);
  if (!reader) return null;
  return db.transaction(async (tx) => {
    const wanted = "id" in tick ? [tick.id] : await openTasksOf(tx, reader.userId, tick.of);
    const mine = wanted.length
      ? await tx.select().from(tasks).where(and(inArray(tasks.id, wanted), eq(tasks.ownerId, reader.userId), isNull(tasks.dismissedAt))).for("update")
      : [];
    if ("id" in tick && mine.length === 0) return null;
    const changed: string[] = [];
    for (const task of mine) {
      if ((task.completedAt !== null) === tick.done) continue;
      if (tick.done) await completeTask(tx, task.id, reader.userId);
      else await reopenTask(tx, task.id, reader.userId);
      changed.push(task.id);
    }
    return { changed, of: "id" in tick ? (await subjectsOf(tx, mine)).get(tick.id) : tick.of };
  });
}

async function openTasksOf(db: DbOrTx, ownerId: string, of: string): Promise<string[]> {
  const agreed = readAgreedSubject(of);
  if (!agreed) return [];
  const onDeals = db.select({ id: activities.dealId }).from(activities).where(and(eq(activities.kind, "meeting"), sql`${activities.payload}->>'recallMeetingId' = ${agreed.meetingId}`));
  const rows = await db.select().from(tasks).where(and(eq(tasks.ownerId, ownerId), isNull(tasks.completedAt), isNull(tasks.dismissedAt), inArray(tasks.dealId, onDeals)));
  return [...(await subjectsOf(db, rows))].flatMap(([id, subject]) => (subject === of ? [id] : []));
}

/**
 * What a task was made from, where another product lists the same: a missed call Cape recorded (older
 * tasks), a question from a Library room (`capture/library-room.ts`), or an item a meeting in Arctic
 * agreed (`modules/meetings/agreed.ts`).
 */
async function subjectsOf(db: DbOrTx, rows: readonly Task[]): Promise<Map<string, string>> {
  const callIds = rows.flatMap((task) => task.callId ?? []);
  const dealIds = [...new Set(rows.flatMap((task) => task.dealId ?? []))];
  const [fromCape, meetings] = await Promise.all([
    callIds.length ? db.select({ id: calls.id, callId: calls.providerCallId }).from(calls).where(and(inArray(calls.id, callIds), eq(calls.provider, "cape"))) : [],
    dealIds.length
      ? db.select({ dealId: activities.dealId, payload: activities.payload }).from(activities)
          .where(and(inArray(activities.dealId, dealIds), eq(activities.kind, "meeting"), or(sql`${activities.payload} ? 'itemTasks'`, sql`${activities.payload} ? 'actionItemsTasked'`)))
      : [],
  ]);
  const out = new Map<string, string>();
  for (const task of rows) {
    const call = task.callId && fromCape.find((one) => one.id === task.callId);
    if (call) out.set(task.id, callSubject(call.callId));
    const question = task.body?.match(/\nRef (dr-\S+-q\S+)\.$/)?.[1];
    if (question) out.set(task.id, roomQuestionSubject(question));
    for (const { dealId, payload } of meetings) {
      const { recallMeetingId: meetingId, recallUrl, itemTasks, actionItemsTasked } = (payload ?? {}) as { recallMeetingId?: string; recallUrl?: string | null; itemTasks?: Record<string, string>; actionItemsTasked?: boolean };
      if (!meetingId || dealId !== task.dealId) continue;
      const pressed = Object.entries(itemTasks ?? {}).find(([, taskId]) => taskId === task.id)?.[0];
      // Made on arrival, a task holds only the item's words and, in its notes, the meeting's address.
      const arrived = actionItemsTasked && recallUrl && task.body?.startsWith("Action item from meeting ") && task.body.endsWith(`Notes: ${arcticDisplayUrl(recallUrl)}`);
      const key = pressed ?? (arrived ? itemKeys([{ text: task.title }])[0] : undefined);
      if (key) out.set(task.id, agreedSubject(meetingId, key));
    }
  }
  return out;
}
