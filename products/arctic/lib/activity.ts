import "server-only";
import { randomBytes } from "node:crypto";
import type { ActivityActorKind, ActivityRead } from "@codefox/shared/contracts/activity.ts";
import { activityAnswer, activityPosition } from "@codefox/shared/contracts/activity-rows.ts";
import { decodeCursor, encodeCursor } from "@codefox/shared/list/cursor";
import { getDb } from "./db";
import { ACTIVITY_ACTIONS, type ActivityAction, type ActivityView } from "./activity-actions";

/**
 * Arctic's activity log: who changed what in a workspace (`activity_log`, lib/schema.pg.sql).
 *
 * One row per act, written by the route that did it, after it succeeded. A row is ids and an action key, never what
 * a record said, so the same row is what the managers read on Settings, Activity log and what Codefox Admin reads,
 * a page at a time, for its one Activity log (`GET /api/admin/activity`, `@codefox/shared/contracts/activity`).
 *
 * Writing never fails the act it records: a log that cannot be written is a warning, not a refused role change. With
 * no database (the in-memory demo) nothing is kept, and the page says there is nothing yet.
 */

export interface ActivityInput {
  orgId: string;
  action: ActivityAction;
  /** The signed-in person who acted; null (or "system", the no-sign-in install) is Arctic itself. */
  actorId: string | null;
  actorKind?: ActivityActorKind;
  subjectType?: string | null;
  subjectId?: string | null;
}

/** Keep one act. Never throws. */
export async function recordActivity(input: ActivityInput): Promise<void> {
  const db = getDb();
  if (!db) return;
  const person = input.actorId && input.actorId !== "system" ? input.actorId : null;
  const kind: ActivityActorKind = input.actorKind ?? (person ? "person" : "system");
  try {
    await db`
      insert into activity_log (id, org_id, actor_kind, actor_id, action, subject_type, subject_id)
      values (${`act_${randomBytes(10).toString("hex")}`}, ${input.orgId}, ${kind}, ${person}, ${input.action},
              ${input.subjectType ?? null}, ${input.subjectId ?? null})`;
  } catch (error) {
    console.warn(`[activity] could not keep ${input.action}: ${String(error).slice(0, 200)}`);
  }
}

interface LogRow {
  id: string;
  at: Date;
  key: string;
  actor_kind: ActivityActorKind;
  actor_id: string | null;
  action: string;
  subject_type: string | null;
  subject_id: string | null;
}

/**
 * Every workspace's entries after a position, oldest first: Codefox Admin's read (`answerActivity`'s `read`). Admin
 * holds one company, so it is asked for the whole server's log, as every other product answers.
 */
export async function activitySince(after: string | null, limit: number): Promise<ActivityRead> {
  const db = getDb();
  if (!db) return { entries: [], next: null };
  const at = activityPosition(after);
  // `::text` first: a parameter postgres.js sees as a timestamp goes through a JS Date, which keeps milliseconds
  // only, and a position cut to the millisecond re-reads the rows beside it. Text reaches Postgres whole.
  const rows = await db<LogRow[]>`
    select id, at, to_char(at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as key,
           actor_kind, actor_id, action, subject_type, subject_id
      from activity_log
     where ${at ? db`(at, id) > (${at.at}::text::timestamptz, ${at.id})` : db`true`}
     order by at, id
     limit ${limit}`;
  return activityAnswer(
    rows.map((row) => ({
      id: row.id,
      at: row.at,
      key: row.key,
      action: row.action,
      actorKind: row.actor_kind,
      actorRef: row.actor_id,
      subjectType: row.subject_type,
      subjectId: row.subject_id,
    })),
  );
}

export const ACTIVITY_PAGE_SIZE = 50;

/**
 * One workspace's log, newest first, for Settings, Activity log. `before` is the `next` of the page above it. The
 * actor's name and address are read from `users` here, on Arctic's own page, and never leave in Admin's read.
 */
export async function activityPage(orgId: string, before: string | null, limit = ACTIVITY_PAGE_SIZE): Promise<{ entries: ActivityView[]; next: string | null }> {
  const db = getDb();
  if (!db) return { entries: [], next: null };
  const cursor = decodeCursor(before);
  const from = cursor && cursor !== "invalid" && cursor.k ? cursor : null;
  const rows = await db<(LogRow & { name: string | null; email: string | null })[]>`
    select a.id, a.at, to_char(a.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as key,
           a.actor_kind, a.actor_id, a.action, a.subject_type, a.subject_id, u.name, u.email
      from activity_log a
      left join users u on u.id = a.actor_id
     where a.org_id = ${orgId}
       ${from ? db`and (a.at, a.id) < (${from.k}::text::timestamptz, ${from.id})` : db``}
     order by a.at desc, a.id desc
     limit ${limit + 1}`;
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    entries: page.map((row) => ({
      id: row.id,
      at: row.at.toISOString(),
      action: row.action,
      label: (ACTIVITY_ACTIONS as Record<string, string>)[row.action] ?? row.action,
      actor: { kind: row.actor_kind, name: row.name, email: row.email },
      subject: { type: row.subject_type, id: row.subject_id },
    })),
    next: rows.length > limit && last ? encodeCursor({ k: last.key, id: last.id }) : null,
  };
}
