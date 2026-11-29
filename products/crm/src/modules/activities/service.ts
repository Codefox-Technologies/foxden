import { and, desc, eq, gte, inArray, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import {
  activities,
  auditEvents,
  analyticsEvents,
  calls,
  contacts,
  deals,
  googleSyncedItems,
  users,
} from "@/db/schema";
import { undoneMoves, undoneMovesBack } from "@/modules/pipelines/stage-moves";

type ActivityKind =
  "note" | "email_sent" | "email_event" | "meeting" | "call" | "stage_changed" | "task_done" | "system";

interface RecordActivityInput {
  kind: ActivityKind;
  subjectType: "contact" | "deal" | "company";
  subjectId: string;
  contactId?: string | null;
  dealId?: string | null;
  actorUserId?: string | null;
  title: string;
  body?: string | null;
  participants?: string[] | null;
  durationMinutes?: number | null;
  outcomeSummary?: string | null;
  /** Full transcript, for transcribed activities (arctic meetings). */
  transcript?: string | null;
  followUpTaskId?: string | null;
  payload?: Record<string, unknown>;
  occurredAt?: Date;
}

/**
 * Every user-visible thing that happens lands here — the unified
 * timeline. Also bumps the linked deal's `last_activity_at` so the
 * health metrics stay warm between nightly recomputes.
 */
export async function recordActivity(tx: DbOrTx, input: RecordActivityInput): Promise<string> {
  const id = newId("act");
  const occurredAt = input.occurredAt ?? new Date();
  await tx.insert(activities).values({
    id,
    kind: input.kind,
    subjectType: input.subjectType,
    subjectId: input.subjectId,
    contactId: input.contactId ?? (input.subjectType === "contact" ? input.subjectId : null),
    dealId: input.dealId ?? (input.subjectType === "deal" ? input.subjectId : null),
    actorUserId: input.actorUserId ?? null,
    title: input.title,
    body: input.body ?? null,
    participants: input.participants ?? null,
    durationMinutes: input.durationMinutes ?? null,
    outcomeSummary: input.outcomeSummary ?? null,
    transcript: input.transcript ?? null,
    followUpTaskId: input.followUpTaskId ?? null,
    payload: input.payload ?? null,
    occurredAt,
  });

  const dealId = input.dealId ?? (input.subjectType === "deal" ? input.subjectId : null);
  // Freshness only moves FORWARD, and only from activity that has ALREADY
  // happened. Backdating is handled by GREATEST below; a FUTURE timestamp had to
  // be handled here, because GREATEST would take it — a meeting scheduled for
  // next month would set `last_activity_at` a month ahead and pin `idle_days` at
  // 0, so a deal nobody had touched would read as freshly worked and
  // `deal_idle` would stop firing for it. Same rule the nightly job
  // (`modules/deals/health.ts`) and the leads list
  // (`lastContactedAtExpr`) apply: a booking is not a touch until it happens.
  //
  // Fennec's own future-dated activities come from the Google Calendar sync,
  // which never sets `dealId`, so this is not reachable that way. The Arctic
  // webhook is: it sets `dealId` from the matched open deal and validates
  // `startedAt` as any ISO datetime with no upper bound. Nothing is dropped —
  // the row is still written, and the nightly job picks its freshness up on the
  // day it actually occurs.
  if (dealId && occurredAt.getTime() <= Date.now()) {
    //
    // Pass the timestamp as an ISO string with an explicit `::timestamptz` cast,
    // not a bare `Date`. In a `GREATEST(col, $1)` position postgres-js can't
    // infer the param type and falls back to a server-side ParameterDescription,
    // whose Date-serialisation path throws `ERR_INVALID_ARG_TYPE: Received an
    // instance of Date` under the driver — sinking every deal-touching write in
    // the vitest test harness (and any code path that isn't the built runtime).
    // A cast text param serialises cleanly and parses to the identical instant.
    const occurredAtIso = occurredAt.toISOString();
    await tx
      .update(deals)
      .set({
        lastActivityAt: sql`GREATEST(${deals.lastActivityAt}, ${occurredAtIso}::timestamptz)`,
        idleDays: sql`CASE WHEN ${deals.lastActivityAt} IS NULL OR ${occurredAtIso}::timestamptz >= ${deals.lastActivityAt} THEN 0 ELSE ${deals.idleDays} END`,
        updatedAt: new Date(),
      })
      .where(eq(deals.id, dealId));
  }
  return id;
}

/**
 * Timeline activity kinds a user may hand-edit or delete. Everything else
 * (stage_changed, email_*, task_done, system) is a system-generated event and
 * stays immutable — deleting one would rewrite history the metrics rely on.
 */
const USER_EDITABLE_KINDS = ["note", "meeting", "call"] as const;

function isUserEditable(kind: string): boolean {
  return (USER_EDITABLE_KINDS as readonly string[]).includes(kind);
}

/**
 * Delete a user-authored timeline entry (note / meeting / call). Any logged-in
 * user may delete any such entry — a shared team timeline (same decision as the
 * call log). System events are immutable. Returns the deleted row, or null when
 * it didn't exist or wasn't a deletable kind.
 */
export async function deleteActivity(tx: DbOrTx, id: string) {
  const [row] = await tx.select().from(activities).where(eq(activities.id, id)).limit(1);
  if (!row || !isUserEditable(row.kind)) return null;
  // A synced Gmail message is stored as a `note`, so this is the code path a rep
  // takes when they delete one of Bastian's leftover drafts off a timeline. The
  // ledger row in `google_synced_items` is what stops the background sync
  // writing it back (auto-sync-core's `shouldRerecord`), so the row must stay —
  // but its `activity_id` has no foreign key, so leaving it set left a pointer
  // to a deleted row. That is the exact shape a RETRACTION is written in
  // (`scripts/retract-synced-drafts.ts` nulls the pointer and keeps the row), so
  // nulling it here makes a delete-from-the-timeline mean the same thing as a
  // retraction, instead of a third state nothing knows how to read.
  await tx
    .update(googleSyncedItems)
    .set({ activityId: null })
    .where(eq(googleSyncedItems.activityId, id));
  await tx.delete(activities).where(eq(activities.id, id));
  return row;
}

/**
 * Edit the body of a user-editable timeline entry (note / meeting / call).
 * Returns true when a row was updated. System events are immutable.
 */
export async function updateActivityBody(tx: DbOrTx, id: string, body: string): Promise<boolean> {
  const [row] = await tx.select({ kind: activities.kind }).from(activities).where(eq(activities.id, id)).limit(1);
  if (!row || !isUserEditable(row.kind)) return false;
  await tx.update(activities).set({ body }).where(eq(activities.id, id));
  return true;
}

/**
 * Timeline for a contact, deal, or company, newest first, joined across links.
 *
 * A meeting's transcript already lives on `activities.transcript` (written by the
 * Arctic ingest), but a CALL's lives on `calls.transcript` — so we left-join the
 * call by its `activity_id` back-link and coalesce the two into the same field.
 * (`payload.callId` is CloudTalk's provider id, not `calls.id`, so it can't be used
 * for this.) Coalescing keeps the returned row shape identical for every caller —
 * the four detail pages and the MCP `timeline` tool — while giving call entries a
 * transcript to show.
 */
export async function timelineFor(
  db: DbOrTx,
  subject: { contactId?: string; dealId?: string; companyId?: string },
  limit = 100,
  /** Only entries strictly older than this — the MCP `timeline` tool's page cursor. */
  opts: { before?: Date } = {},
) {
  const conditions = [];
  if (subject.contactId) conditions.push(eq(activities.contactId, subject.contactId));
  if (subject.dealId) conditions.push(eq(activities.dealId, subject.dealId));
  if (subject.companyId) {
    const companyId = subject.companyId;
    conditions.push(
      or(
        and(eq(activities.subjectType, "company"), eq(activities.subjectId, companyId)),
        inArray(
          activities.contactId,
          db.select({ id: contacts.id }).from(contacts).where(eq(contacts.companyId, companyId)),
        ),
        inArray(
          activities.dealId,
          db.select({ id: deals.id }).from(deals).where(eq(deals.companyId, companyId)),
        ),
      )!,
    );
  }
  if (conditions.length === 0) return [];
  const subjectWhere = conditions.length === 1 ? conditions[0] : or(...conditions);
  const rows = await db
    .select({
      activity: activities,
      callId: calls.id,
      callTranscript: calls.transcript,
      callRecordingUrl: calls.recordingUrl,
    })
    .from(activities)
    .leftJoin(calls, eq(calls.activityId, activities.id))
    .where(opts.before ? and(subjectWhere, lt(activities.occurredAt, opts.before)) : subjectWhere)
    .orderBy(desc(activities.occurredAt))
    .limit(limit);
  return rows.map((r) => ({
    ...r.activity,
    transcript: r.activity.transcript ?? r.callTranscript ?? null,
    recordingUrl: r.callRecordingUrl ?? null,
    // The `calls` row behind a call entry, so a reader can ask get_call for it.
    callId: r.callId ?? null,
  }));
}

/**
 * One timeline entry in full (the MCP `get_activity`): the row the
 * timeline returns, with its body and transcript uncut. The timeline tool cuts
 * a body at a thousand characters, which left a long email's one important
 * line only in the quoted foot of a reply chain. Null when no entry has the id.
 */
export async function getActivity(db: DbOrTx, id: string) {
  const [row] = await db
    .select({
      activity: activities,
      callId: calls.id,
      callTranscript: calls.transcript,
      callRecordingUrl: calls.recordingUrl,
    })
    .from(activities)
    .leftJoin(calls, eq(calls.activityId, activities.id))
    .where(eq(activities.id, id))
    .limit(1);
  if (!row) return null;
  return {
    ...row.activity,
    transcript: row.activity.transcript ?? row.callTranscript ?? null,
    recordingUrl: row.callRecordingUrl ?? null,
    callId: row.callId ?? null,
  };
}

export async function writeAudit(
  tx: DbOrTx,
  input: {
    actorUserId?: string | null;
    /** A Partner Portal account — never a `users` row, so it needs its own column. */
    actorPartnerUserId?: string | null;
    action: string;
    entityType: string;
    entityId: string;
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
  },
): Promise<string> {
  // The id is returned so a stage move can name its own audit row as the proof
  // of a milestone (`modules/milestones`), which a later move back voids by.
  const id = newId("aud");
  await tx.insert(auditEvents).values({
    id,
    actorUserId: input.actorUserId ?? null,
    actorPartnerUserId: input.actorPartnerUserId ?? null,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    before: input.before ?? null,
    after: input.after ?? null,
  });
  return id;
}

/**
 * A stage move's two records, written together by every record type that has
 * stages (deal, lead, partnership lead): the timeline line a person reads and
 * the `<entity>.stage_changed` audit row the reports, the milestone log and a
 * later move back read. The audit id is returned for the milestone proof.
 */
export async function recordStageChange(
  tx: DbOrTx,
  input: {
    entity: "deal" | "lead" | "partner_lead";
    entityId: string;
    actorUserId: string | null;
    activity: Omit<RecordActivityInput, "actorUserId">;
    before: Record<string, unknown>;
    after: Record<string, unknown>;
  },
): Promise<string> {
  await recordActivity(tx, { ...input.activity, actorUserId: input.actorUserId });
  return writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: `${input.entity}.stage_changed`,
    entityType: input.entity,
    entityId: input.entityId,
    before: input.before,
    after: input.after,
  });
}

/**
 * What a person's move back to `target` says about the moves before it, for
 * its own audit row, where it goes as it is: whether the earlier move was a
 * mistake (null when nobody answered, as with a call over MCP that left it
 * out); `undoes`, the audit ids of the forward moves it takes back
 * (`undoneMoves`); `undoesMovesBack`, the earlier moves back whose own proofs
 * it takes back (`undoneMovesBack`); and, for a deal, `undoesOpening` when it
 * takes back the stage the deal was opened in. Read from the audit trail,
 * which outlives the record, so the milestone log voids exactly those when the
 * answer is Yes, and anyone can see later what a Yes took back.
 * `key` is where the rows keep the stage: `stageId` for a deal, `status` for a lead.
 * A deal names `stageNow`: the stage it was opened in (the one its first move
 * left, else this one) joins the walk as its oldest entry.
 */
export async function moveBackAnswer(
  tx: DbOrTx,
  input: {
    action: string;
    entityType: string;
    entityId: string;
    key: "stageId" | "status";
    rank: (stage: string) => number;
    target: string;
    earlierMoveWasMistake: boolean | null | undefined;
    stageNow?: string;
  },
): Promise<{ earlierMoveMistake: boolean | null; undoes: string[]; undoesMovesBack: string[]; undoesOpening?: true }> {
  const rows = await tx
    .select({ id: auditEvents.id, before: auditEvents.before, after: auditEvents.after })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.entityType, input.entityType),
        eq(auditEvents.entityId, input.entityId),
        eq(auditEvents.action, input.action),
      ),
    )
    // created_at alone is not a total order; the id breaks the tie.
    .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id));
  const stage = (side: Record<string, unknown> | null) => {
    const value = side?.[input.key];
    return typeof value === "string" ? value : null;
  };
  const history = rows.map((r) => ({
    id: r.id,
    from: stage(r.before),
    to: stage(r.after),
    mistake: r.after?.earlierMoveMistake === true,
  }));
  const opening = "opening";
  if (input.stageNow !== undefined) {
    history.push({ id: opening, from: null, to: rows.length ? stage(rows.at(-1)!.before) : input.stageNow, mistake: false });
  }
  const undone = undoneMoves(history, input.rank, input.target);
  return {
    earlierMoveMistake: input.earlierMoveWasMistake ?? null,
    undoes: undone.filter((id) => id !== opening),
    undoesMovesBack: undoneMovesBack(history, input.rank, input.target),
    ...(undone.includes(opening) ? { undoesOpening: true as const } : {}),
  };
}

interface ActivityFilters {
  action?: string;
  entityType?: string;
  /** Only honored for team scope; mine scope is always pinned to the current user. */
  actorUserId?: string;
  from?: Date;
  to?: Date;
}

/**
 * Audit-event feed for the MCP-access activity panel. `mine` pins the actor to
 * the current user; `team` shows everyone (the caller gates who may ask for it).
 * Shares the same shape as the /settings/audit query so the two stay consistent.
 */
export async function listActivity(
  db: DbOrTx,
  opts: {
    scope: "mine" | "team";
    currentUserId: string;
    filters?: ActivityFilters;
    limit?: number;
    offset?: number;
  },
) {
  const f = opts.filters ?? {};
  const conditions: SQL[] = [];
  if (opts.scope === "mine") conditions.push(eq(auditEvents.actorUserId, opts.currentUserId));
  else if (f.actorUserId) conditions.push(eq(auditEvents.actorUserId, f.actorUserId));
  if (f.action) conditions.push(eq(auditEvents.action, f.action));
  if (f.entityType) conditions.push(eq(auditEvents.entityType, f.entityType));
  if (f.from) conditions.push(gte(auditEvents.createdAt, f.from));
  if (f.to) conditions.push(lte(auditEvents.createdAt, f.to));

  return db
    .select({ event: auditEvents, actorName: users.name })
    .from(auditEvents)
    .leftJoin(users, eq(users.id, auditEvents.actorUserId))
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
    .limit(opts.limit ?? 200)
    .offset(opts.offset ?? 0);
}

/** Distinct action + entity-type values, for the activity filter dropdowns. */
export async function activityFacets(db: DbOrTx): Promise<{ actions: string[]; entityTypes: string[] }> {
  const [actions, entityTypes] = await Promise.all([
    db.selectDistinct({ v: auditEvents.action }).from(auditEvents).orderBy(auditEvents.action),
    db.selectDistinct({ v: auditEvents.entityType }).from(auditEvents).orderBy(auditEvents.entityType),
  ]);
  return {
    actions: actions.map((r) => r.v),
    entityTypes: entityTypes.map((r) => r.v),
  };
}

type AnalyticsEventType =
  | "lead_captured"
  | "contact_created"
  | "deal_created"
  | "deal_stage_changed"
  | "deal_won"
  | "deal_lost"
  | "email_sent"
  | "email_opened"
  | "email_clicked"
  | "email_bounced"
  | "task_completed"
  | "sla_met"
  | "sla_breached"
  | "sequence_enrolled"
  | "sequence_completed"
  | "sequence_stopped";

export async function trackEvent(
  tx: DbOrTx,
  eventType: AnalyticsEventType,
  refs: {
    brandId?: string | null;
    contactId?: string | null;
    dealId?: string | null;
    pipelineId?: string | null;
    stageId?: string | null;
    payload?: Record<string, unknown>;
  } = {},
): Promise<void> {
  await tx.insert(analyticsEvents).values({
    id: newId("evt"),
    eventType,
    brandId: refs.brandId ?? null,
    contactId: refs.contactId ?? null,
    dealId: refs.dealId ?? null,
    pipelineId: refs.pipelineId ?? null,
    stageId: refs.stageId ?? null,
    payload: refs.payload ?? {},
  });
}
