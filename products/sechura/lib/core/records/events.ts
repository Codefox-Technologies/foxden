import { sql, type SQL } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { one, type Tx } from "@/lib/db/tx";
import type { EventCause, Id } from "../types";

export type RecordEventKind =
  | "created" | "updated" | "stage_changed" | "moved_board" | "archived" | "restored"
  | "linked" | "unlinked" | "reparented" | "commented" | "converted"
  /** A time entry was logged against the record: no field changes, cause_ref `time_entry:<id>`. */
  | "time_logged"
  /** `comment_change` says what happened to the comment. */
  | "comment_changed"
  /** Placed elsewhere in its board's manual order (attr `rank`); no version change. */
  | "reordered";

export type EventAttr = "title" | "parent_id" | "board_id" | "client_account_id" | "archived_at" | "rank" | "client_hidden";
export type EventFieldChange =
  | { fieldId: Id; before: unknown; after: unknown }
  | { attr: EventAttr; before: unknown; after: unknown };

export interface RecordEventInput {
  workspaceId: Id; recordId: Id; boardId: Id; kind: RecordEventKind;
  actor: Actor; cause: EventCause; causeRef: string | null; recordVersion: number;
  fields: EventFieldChange[];
}

const j = (v: unknown) => (v === undefined || v === null ? sql`NULL::jsonb` : sql`${JSON.stringify(v)}::jsonb`);

/**
 * A record and its event are one statement, so these are parts of a WITH. Values are recorded in STORED form
 * (stage and choice ids), so history survives relabelling.
 */
export function eventParts(e: RecordEventInput): SQL {
  const event = sql`e AS (
    INSERT INTO record_event (workspace_id, record_id, board_id, kind, principal_id, principal_kind, channel,
                              cause, cause_ref, config_revision, record_version)
    SELECT ${e.workspaceId}, ${e.recordId}, ${e.boardId}, ${e.kind}, ${e.actor.principal.id}, ${e.actor.principal.kind},
           ${e.actor.channel}, ${e.cause}, ${e.causeRef}, w.config_revision, ${e.recordVersion}
    FROM workspace w WHERE w.id = ${e.workspaceId}
    RETURNING id)`;
  if (!e.fields.length) return event;
  return sql`${event}, ef AS (
    INSERT INTO record_event_field (event_id, field_id, attr, before, after)
    SELECT e.id, v.* FROM e, (VALUES ${sql.join(e.fields.map((f) => "fieldId" in f
      ? sql`(${f.fieldId}::uuid, NULL::text, ${j(f.before)}, ${j(f.after)})`
      : sql`(NULL::uuid, ${f.attr}::text, ${j(f.before)}, ${j(f.after)})`), sql`, `)}) v)`;
}

/** Runs inside the command's transaction. Returns the event id. */
export async function appendRecordEvent(tx: Tx, e: RecordEventInput): Promise<number> {
  return Number((await one<{ id: string }>(tx, sql`WITH ${eventParts(e)} SELECT id::text FROM e`))!.id);
}
