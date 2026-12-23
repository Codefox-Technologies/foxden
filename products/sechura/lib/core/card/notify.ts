import { sql } from "drizzle-orm";
import { notificationPrefsFor } from "@/lib/core/preferences/store";
import { wantsNotice } from "@/lib/core/preferences/keys";
import { loadAccessScope } from "@/lib/access/boards";
import { canReadRecord, recordAccessView } from "@/lib/access/decision";
import { one, rows, withCommandTx, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { queuePush } from "@/lib/push/queue";
import { loadTypeDefs, typeOfRecord } from "../defs";
import { registerWriteHook, type RecordChange } from "../records/hooks";
import { loadRecords } from "../records/rows";
import { notifiesOnAssign } from "../roles";
import type { EventCause, Id, ObjectTypeDef, RecordRow } from "../types";
import { notifiable, principalCanRead, readerActor } from "./access";
import { parseMentions } from "./comments";

/** `automation`: written by an automation's `notify` action. */
export type NotificationKind = "mention" | "assigned" | "comment_on_followed" | "stage_changed_on_followed" | "automation" | "approval"
  | "reply"
  | "reminder"
  /** Told to the board's owner, or with none its managers. */
  | "request"
  /** About a board, not a record. */
  | "shared";

/**
 * Runs inside every record command's transaction and only decides whether anyone could be told; the job is
 * enqueued in the same transaction and the fan-out runs on the worker.
 */
export async function enqueueNotifications(tx: Tx, change: RecordChange): Promise<void> {
  const rec = change.record;
  const defs = await loadTypeDefs(tx, rec.objectTypeId);
  const before = change.before ? new Set(assigneesOf(defs, change.before.values)) : new Set<Id>();
  // Values arriving in bulk (an import, a template's samples, a conversion) tell nobody, or one CSV would
  // send a notice per row.
  const assigned = BULK_CAUSES.has(change.cause ?? "command") ? [] : assigneesOf(defs, rec.values).filter((id) => !before.has(id));
  const statusChanged = change.kind !== "created"
    && change.touchedFieldIds.some((fid) => defs.fields.find((f) => f.id === fid)?.type === "status");
  // An edit that adds a mention tells the newly mentioned. Nothing else about a changed update notifies.
  let mentioned: Id[] = [];
  if (change.kind === "comment_changed") {
    const e = await one<{ before_body: string; mentions: Id[] }>(tx, sql`
      SELECT cc.before_body, c.mentions FROM comment_change cc JOIN comment c ON c.id = cc.comment_id
      WHERE cc.event_id = ${change.eventId} AND cc.action = 'edited'`);
    if (e) {
      const had = new Set(parseMentions(e.before_body));
      mentioned = (e.mentions ?? []).filter((id) => !had.has(id));
    }
    if (!mentioned.length) return;
  }
  const request = change.kind === "created" && change.actor.principal.kind === "client";
  if (change.kind !== "commented" && !assigned.length && !statusChanged && !mentioned.length && !request) return;
  const payload: DeliverPayload = {
    workspaceId: rec.workspaceId, recordId: rec.id, eventId: change.eventId, actorId: change.actor.principal.id,
    commented: change.kind === "commented", assigned, statusChanged, ...(mentioned.length ? { mentioned } : {}), ...(request ? { request } : {}),
    ...(change.kind === "commented" ? { originalMentions: (await one<{ mentions: Id[] }>(tx, sql`
      SELECT mentions FROM comment WHERE event_id = ${change.eventId}`))?.mentions ?? [] } : {}),
  };
  await enqueueJob(tx, "notify.deliver", { ...payload }, { idempotencyKey: `notify.deliver:${change.eventId}` });
}

const BULK_CAUSES: ReadonlySet<EventCause> = new Set(["import", "template", "conversion"]);

/** Telling someone never lets them read the record: only a participant field grants access. */
function assigneesOf(defs: ObjectTypeDef, values: Record<string, unknown>): Id[] {
  const ids = new Set<Id>();
  for (const f of defs.fields) {
    if (f.archivedAt || !notifiesOnAssign(f)) continue;
    const v = values[f.key];
    if (typeof v === "string") ids.add(v);
    else if (Array.isArray(v)) for (const x of v) if (typeof x === "string") ids.add(x);
  }
  return [...ids];
}

export interface DeliverPayload {
  workspaceId: Id; recordId: Id; eventId: number; actorId: Id;
  commented: boolean; assigned: Id[]; statusChanged: boolean;
  /** A client raised this record as a request. */
  request?: boolean;
  /** People an edit newly mentions. */
  mentioned?: Id[];
  /** A queued post must not inherit mentions added by a later edit. */
  originalMentions?: Id[];
}

/**
 * One notification per person, of the first matching kind they want; never the writer. Idempotent (UNIQUE
 * recipient+event). Each recipient's access is checked AT DELIVERY, and again by the inbox on every read.
 */
export async function deliverNotifications(p: DeliverPayload): Promise<number> {
  return withCommandTx(async (tx) => {
    const typeId = await typeOfRecord(tx, p.workspaceId, p.recordId);
    if (!typeId) return 0;
    const defs = await loadTypeDefs(tx, typeId);
    const [loaded] = await loadRecords(tx, defs, [p.recordId]);
    if (!loaded) return 0;
    const rec = loaded.row;
    // Why each person may hear of this, the closest to them first.
    const recipients = new Map<Id, NotificationKind[]>();
    const add = (ids: Iterable<Id>, kind: NotificationKind) => {
      for (const id of ids) if (id !== p.actorId) recipients.set(id, [...(recipients.get(id) ?? []), kind]);
    };
    let followers: Id[] | null = null;
    const loadFollowers = async () => (followers ??= (await rows<{ principal_id: Id }>(tx, sql`
      SELECT principal_id FROM follower WHERE record_id = ${rec.id} ORDER BY created_at, principal_id`)).map((r) => r.principal_id));

    if (p.request) add(await requestRecipients(tx, defs, rec), "request");

    let commentId: Id | null = null;
    let fallback: Id[] = [];
    if (p.commented) {
      const c = await one<{ id: Id; mentions: Id[]; parent_id: Id | null; deleted_at: unknown; by_client: boolean }>(tx, sql`
        SELECT c.id, c.mentions, c.parent_id, c.deleted_at, a.kind = 'client' AS by_client
        FROM comment c JOIN principal a ON a.id = c.author_id WHERE c.event_id = ${p.eventId}`);
      if (c && !c.deleted_at) {
        commentId = c.id;
        add(p.originalMentions ? c.mentions.filter((id) => p.originalMentions!.includes(id)) : c.mentions, "mention");
        // A reply tells the update's author and everyone already in the thread.
        if (c.parent_id) add((await rows<{ author_id: Id }>(tx, sql`
          SELECT author_id FROM (
            SELECT author_id, created_at, id FROM comment WHERE id = ${c.parent_id}
            UNION ALL SELECT author_id, created_at, id FROM comment WHERE parent_id = ${c.parent_id} AND event_id < ${p.eventId}) t
          ORDER BY created_at, id`)).map((r) => r.author_id), "reply");
        add(await loadFollowers(), "comment_on_followed");
        // When nobody on the team would hear a client's message, whoever hears requests does, whatever they turned
        // off themselves.
        if (c.by_client) {
          const prefs = await notificationPrefsFor(tx, [...recipients.keys()]);
          let heard = false;
          for (const [id, reasons] of recipients)
            if ((heard = reasons.some((k) => wantsNotice(prefs.get(id), k, "inbox")) && (await notifiable(tx, defs, rec, id)))) break;
          if (!heard) add(fallback = await requestRecipients(tx, defs, rec), "comment_on_followed");
        }
      }
    }
    if (p.mentioned?.length) {
      const c = await one<{ comment_id: Id }>(tx, sql`
        SELECT cc.comment_id FROM comment_change cc JOIN comment c ON c.id = cc.comment_id
        WHERE cc.event_id = ${p.eventId} AND c.deleted_at IS NULL`);
      if (c) {
        commentId = c.comment_id;
        add(p.mentioned, "mention");
      }
    }
    add(p.assigned, "assigned");
    if (p.statusChanged) add(await loadFollowers(), "stage_changed_on_followed");

    // Told only to someone who can see a field of that kind that the event changed.
    let changed: Array<{ id: Id; type: string }> | null = null;
    const loadChanged = async () => (changed ??= await rows<{ id: Id; type: string }>(tx, sql`
      SELECT f.id, f.type FROM record_event_field ef JOIN field f ON f.id = ef.field_id WHERE ef.event_id = ${p.eventId}`));
    let written = 0;
    // Absent: everything.
    const prefs = await notificationPrefsFor(tx, [...recipients.keys()]);
    for (const [recipientId, reasons] of recipients) {
      const wanted = fallback.includes(recipientId) ? reasons : reasons.filter((k) => wantsNotice(prefs.get(recipientId), k, "inbox"));
      if (!wanted.length) continue;
      const who = await readerActor(tx, rec.workspaceId, recipientId);
      // Agents get no in-app rows. This is `notifiable`'s rule, inlined for its field-kind test.
      if (!who || who.principal.kind === "agent") continue;
      const scope = await loadAccessScope(tx, who);
      if (!canReadRecord(scope, recordAccessView(defs, rec))) continue;
      const seen = scope.rules.hidden.size ? (await loadChanged()).filter((f) => !scope.rules.hidden.has(f.id)) : null;
      const kind = wanted.find((k) => !seen || !FIELD_NOTICES[k] || seen.some((f) => FIELD_NOTICES[k]!.includes(f.type)));
      if (!kind) continue;
      const r = await rows(tx, sql`
        INSERT INTO notification (id, workspace_id, recipient_id, record_id, event_id, kind, comment_id)
        VALUES (${newId()}, ${rec.workspaceId}, ${recipientId}, ${rec.id}, ${p.eventId}, ${kind}, ${commentId})
        ON CONFLICT (recipient_id, event_id) WHERE effect_id IS NULL AND approval_ref IS NULL AND reminder_id IS NULL DO NOTHING RETURNING id`);
      written += r.length;
      if (r.length) await queuePush(tx, recipientId, rec.id);
    }
    return written;
  });
}

/** In the transaction that added them; never whoever added them. With `message`, given the board. */
export async function tellAddedToBoard(tx: Tx, a: { workspaceId: Id; boardId: Id; principalId: Id; actorId: Id; message?: string }): Promise<void> {
  if (a.principalId === a.actorId) return;
  const who = await readerActor(tx, a.workspaceId, a.principalId);
  if (!who || who.principal.kind === "agent") return;
  // Given a board to own (`message`): always told, whatever they chose about boards shared with them.
  if (!a.message && !wantsNotice((await notificationPrefsFor(tx, [a.principalId])).get(a.principalId), "shared", "inbox")) return;
  await tx.execute(sql`
    INSERT INTO notification (id, workspace_id, recipient_id, board_id, kind, actor_id, message, sort_key)
    VALUES (${newId()}, ${a.workspaceId}, ${a.principalId}, ${a.boardId}, 'shared', ${a.actorId}, ${a.message ?? null}, (SELECT COALESCE(max(id), 0) FROM record_event))`);
  await queuePush(tx, a.principalId, { boardId: a.boardId });
}

/** The board's owner; with none who can read it, the workspace's managers. */
async function requestRecipients(tx: Tx, defs: ObjectTypeDef, rec: RecordRow): Promise<Id[]> {
  const owner = (await one<{ owner_id: Id }>(tx, sql`SELECT owner_id FROM board WHERE id = ${rec.boardId}`))?.owner_id;
  if (owner && (await principalCanRead(tx, defs, rec, owner))) return [owner];
  return (await rows<{ id: Id }>(tx, sql`
    SELECT id FROM principal WHERE workspace_id = ${rec.workspaceId} AND kind = 'member' AND role = 'admin' AND deactivated_at IS NULL ORDER BY id`)).map((r) => r.id);
}

/** Told only to someone who can see one such changed field. */
export const FIELD_NOTICES: Partial<Record<NotificationKind, string[]>> = {
  assigned: ["person", "people"],
  stage_changed_on_followed: ["status"],
};

export function registerCardHooks(): void {
  const g = globalThis as unknown as { __workCardHooks?: () => void };
  g.__workCardHooks ??= registerWriteHook(enqueueNotifications);
}
