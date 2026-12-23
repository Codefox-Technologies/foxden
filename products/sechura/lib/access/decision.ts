import { DomainError, notFound } from "@/lib/core/errors";
import type { EditPreset, FieldDef, Id, ObjectTypeDef } from "@/lib/core/types";
import { capabilitiesOf } from "./capabilities";
import { grantOn, type AccessScope } from "./boards";
import { assertPortalWrite, portalCovers } from "./portal";
import { passesRules } from "./rules/decide";

export interface RecordAccessView {
  id: Id; boardId: Id; objectTypeId: Id; clientAccountId: Id | null; archivedAt: Date | null;
  /** Participant person/people field holders. Followers never grant access. */
  participantIds: Id[];
  /** Governs edit_assigned. */
  assigneeIds: Id[];
  /**
   * What record rules read: the record's own values, by key in API form, and its attributes, copied from the
   * UNMASKED row. A rule that reads something absent here sees it as missing, so a hand-built view can only
   * fail a rule, never pass one.
   */
  values?: Readonly<Record<string, unknown>>;
  title?: string; number?: number;
  createdBy?: Id; updatedBy?: Id; createdAt?: Date; updatedAt?: Date;
}

/**
 * Marks rows a reader's field rules have masked. Deciding access from them would judge a hidden
 * participant field as empty, so `recordAccessView` refuses them.
 */
export const MASKED = Symbol("sechura.masked");

export function participantFields(defs: ObjectTypeDef): FieldDef[] {
  if ((defs as { [READER_VIEW]?: true })[READER_VIEW]) throw new Error("access decisions need the type's full definitions, not a reader's view of them");
  return defs.fields.filter((f) => (f.type === "person" || f.type === "people") && f.options.participant && !f.archivedAt);
}

/** Marks a type definition narrowed to one reader's visible fields: presentation only. */
export const READER_VIEW = Symbol("sechura.readerView");

/**
 * The type as this reader may see it, for laying out columns and headings. Never pass it to an access
 * decision: `participantFields` refuses it.
 */
export function visibleDefs(scope: AccessScope, defs: ObjectTypeDef): ObjectTypeDef {
  if (defs.fields.some((f) => f.options.targetBoardIds || f.options.sourceType)) {
    const visible = new Set([...scope.grants.keys()].map((id) => scope.boards.get(id)?.objectTypeId));
    defs = { ...defs, fields: defs.fields.map((f) => {
      if (!f.options.targetBoardIds && !f.options.sourceType) return f;
      const options = { ...f.options };
      if (options.targetBoardIds) options.targetBoardIds = options.targetBoardIds.filter((id) => scope.grants.has(id));
      if (options.sourceType && !visible.has(options.sourceType)) delete options.sourceType;
      return { ...f, options };
    }) };
  }
  if (!defs.fields.some((f) => scope.rules.hidden.has(f.id) || scope.rules.readOnly.has(f.id))) return defs;
  const view: ObjectTypeDef = {
    ...defs,
    fields: defs.fields.filter((f) => !scope.rules.hidden.has(f.id)).map((f) => (scope.rules.readOnly.has(f.id) ? { ...f, readOnly: true } : f)),
    stages: new Map([...defs.stages].filter(([id]) => !scope.rules.hidden.has(id))),
  };
  Object.defineProperty(view, READER_VIEW, { value: true, enumerable: false });
  return view;
}

export function recordAccessView(
  defs: ObjectTypeDef,
  rec: {
    id: Id; boardId: Id; clientAccountId: Id | null; archivedAt: Date | null; values: Record<string, unknown>;
    title?: string; number?: number; createdBy?: Id; updatedBy?: Id; createdAt?: Date; updatedAt?: Date;
  },
): RecordAccessView {
  if ((rec as { [MASKED]?: true })[MASKED]) throw new Error("recordAccessView needs the unmasked row (a reader's field rules removed values from this one)");
  const ids = new Set<Id>();
  for (const f of participantFields(defs)) {
    const v = rec.values[f.key];
    if (typeof v === "string") ids.add(v);
    else if (Array.isArray(v)) for (const x of v) if (typeof x === "string") ids.add(x);
  }
  const participantIds = [...ids];
  return {
    id: rec.id, boardId: rec.boardId, objectTypeId: defs.id, clientAccountId: rec.clientAccountId,
    archivedAt: rec.archivedAt, participantIds, assigneeIds: participantIds,
    values: { ...rec.values }, title: rec.title, number: rec.number,
    createdBy: rec.createdBy, updatedBy: rec.updatedBy, createdAt: rec.createdAt, updatedAt: rec.updatedAt,
  };
}

export function mayParticipate(scope: AccessScope): boolean {
  const k = scope.actor.principal.kind;
  return (k === "member" || k === "guest" || k === "agent") && capabilitiesOf(scope.actor).has("records.read");
}

/**
 * Record rules only narrow the board grant: a named participant keeps their grant whatever the rules say,
 * and a rule never grants beyond the board. Field rules decide which fields are readable, not the record.
 */
export function canReadRecord(scope: AccessScope, rec: RecordAccessView): boolean {
  // A client reads nothing on the staff path; inside its one granted command, the granted record alone.
  if (scope.actor.principal.kind === "client") return portalCovers(scope, rec);
  // A public link's records are the view's FILTERED rows, which only `recordReadPredicate` can decide. This
  // form refuses every record, so the public surface lists only through `listRecords`.
  if (scope.actor.principal.kind === "public") return false;
  if (grantOn(scope, rec.boardId).read && passesRules(scope, rec, "read")) return true;
  if (!mayParticipate(scope)) return false;
  // Participants never on a private board, whose owner alone decides who reads it. An agent's participant
  // grant stops there too: its keys and webhook are an admin's to set, and a private board excludes admins.
  const priv = scope.boards.get(rec.boardId)?.visibility === "private";
  return (rec.participantIds.includes(scope.actor.principal.id) && !(priv && scope.actor.principal.kind === "agent"))
    || (scope.approvalRecords.get(rec.id) === rec.objectTypeId && !priv);
}

export function privateBoardIds(scope: AccessScope): Id[] {
  return [...scope.boards.values()].filter((b) => b.visibility === "private").map((b) => b.id);
}

/** Whether a participant path could reach any record of this type, beyond board grants. */
export function participantReach(scope: AccessScope, defs: ObjectTypeDef): boolean {
  if (!mayParticipate(scope)) return false;
  if (participantFields(defs).length > 0) return true;
  for (const t of scope.approvalRecords.values()) if (t === defs.id) return true;
  return false;
}

export type WriteAction = "create" | "update" | "stage" | "link" | "comment" | "archive" | "restore" | "move_board";

const CONTENT: ReadonlySet<WriteAction> = new Set(["create", "update", "stage", "link", "comment"]);
const ASSIGNED: ReadonlySet<WriteAction> = new Set(["update", "stage", "link", "comment"]);

export function presetAllows(preset: EditPreset | null, action: WriteAction, isAssignee: boolean): boolean {
  switch (preset) {
    case "edit_all": return true;
    case "edit_content": return CONTENT.has(action);
    case "edit_assigned": return action === "comment" || (isAssignee && ASSIGNED.has(action));
    case "view_comment": return action === "comment";
    default: return false;
  }
}

/**
 * Needs write capability from the board's preset AND the read decision, on the record BEFORE (null for
 * create) and AFTER the change, so a change of assignee or board can't move a record out of the caller's
 * reach. `afterAction` lets a board move check `move_board` on the source and `create` on the destination.
 */
export function assertCanWrite(
  scope: AccessScope,
  action: WriteAction,
  before: RecordAccessView | null,
  after: RecordAccessView,
  afterAction: WriteAction = action,
): void {
  if (scope.actor.principal.kind === "client") return assertPortalWrite(scope, action, before, after, afterAction);
  const caps = capabilitiesOf(scope.actor);
  if (!caps.has("records.write")) {
    if (before && !canReadRecord(scope, before)) throw notFound();
    throw new DomainError("forbidden", "You can't change records here.");
  }
  // Archiving (and restoring) needs its own capability, which a role bundle may withhold.
  if ((action === "archive" || action === "restore") && !caps.has("records.archive")) {
    if (before && !canReadRecord(scope, before)) throw notFound();
    throw new DomainError("forbidden", "You can't archive records here.");
  }
  const me = scope.actor.principal.id;
  if (before) {
    if (!canReadRecord(scope, before)) throw notFound();
    if (!presetAllows(grantOn(scope, before.boardId).preset, action, before.assigneeIds.includes(me)))
      throw new DomainError("forbidden", "You can't make that change on this board.");
  }
  // A record rule on this action must hold before the change, participants included…
  if (before && !passesRules(scope, before, action))
    throw new DomainError("forbidden", "You can't make that change on this record.");
  // …and after, like the read decision: a change can't take a record out of the caller's reach.
  if (!canReadRecord(scope, after) || !presetAllows(grantOn(scope, after.boardId).preset, afterAction, after.assigneeIds.includes(me))
    || !passesRules(scope, after, afterAction))
    throw new DomainError("forbidden", before
      ? "That change would move the record somewhere you can't edit."
      : "You can't add records to this board.");
  // A new record takes its board's own client by itself, whoever makes it.
  const boards = !before && after.clientAccountId === (scope.boards.get(after.boardId)?.clientAccountId ?? null);
  if (!boards && (before?.clientAccountId ?? null) !== after.clientAccountId && !mayChangeClientAccount(scope))
    throw new DomainError("forbidden", "Only a manager can change a record's client account.");
}

/** A field hidden from this reader is left out everywhere, as if it didn't exist. */
export const fieldHidden = (scope: AccessScope, fieldId: Id): boolean => scope.rules.hidden.has(fieldId);

/** A field this person may read but not change (hidden ones included). Automations and the System actor have none. */
export const fieldReadOnly = (scope: AccessScope, fieldId: Id): boolean => scope.rules.hidden.has(fieldId) || scope.rules.readOnly.has(fieldId);

/** An admin member, or an automation acting on its grants; never a client. */
export function mayChangeClientAccount(scope: AccessScope): boolean {
  const p = scope.actor.principal;
  return (p.kind === "member" && p.role === "admin") || p.kind === "automation";
}

/**
 * The board's owner or a manager, in the app. Never a machine, as with everything that lets a client see
 * more.
 */
export function mayShareWithClient(scope: AccessScope, boardId: Id): boolean {
  const p = scope.actor.principal;
  return p.kind === "member" && scope.actor.channel === "ui" && (p.role === "admin" || scope.boards.get(boardId)?.ownerId === p.id);
}
