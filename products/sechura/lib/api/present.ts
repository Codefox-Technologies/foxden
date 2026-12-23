import type { AccessScope } from "@/lib/access/boards";
import { grantOn } from "@/lib/access/boards";
import type { RecordView } from "@/lib/core/records/read";
import type { FieldDef, Id, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import { fieldType, isComputed } from "@/lib/core/fields/registry";
import type { Tx } from "@/lib/db/tx";
import { readableIds, visibleTypeIds } from "./lookups";
import { attrLabels, nounsOf, notifiesOnAssign, rolesOf } from "@/lib/core/roles";
import { layoutOf, resolveCard, type CardLayout } from "@/lib/core/card/layout";

/**
 * A record carries its board and type by KEY. The id of a parent the caller can't read is null, and so is
 * the board of a record read only as a participant on a board they can't read.
 */
export interface RecordWire {
  id: Id; displayId: string; number: number; title: string;
  board: string | null; objectType: string; parentId: Id | null;
  values: Record<string, unknown>; version: number;
  archivedAt: string | null; createdAt: string; createdBy: Id; updatedAt: string; updatedBy: Id;
  /** AI cells still computing, or holding an error value with its reason (only those whose value the caller may see). */
  ai?: RecordRow["ai"];
}

export function recordWire(scope: AccessScope, defs: ObjectTypeDef, r: RecordRow, parentReadable: boolean): RecordWire {
  return {
    id: r.id, displayId: r.displayId, number: r.number, title: r.title,
    board: scope.grants.has(r.boardId) ? scope.boards.get(r.boardId)!.key : null, objectType: defs.key,
    parentId: parentReadable ? r.parentId : null,
    values: r.values, version: r.version,
    ...(r.ai ? { ai: r.ai } : {}),
    archivedAt: r.archivedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(), createdBy: r.createdBy,
    updatedAt: r.updatedAt.toISOString(), updatedBy: r.updatedBy,
  };
}

export async function recordsWire(tx: Tx, scope: AccessScope, defs: ObjectTypeDef, list: RecordRow[]): Promise<RecordWire[]> {
  const ok = await readableIds(tx, scope, list.map((r) => r.parentId).filter((x): x is Id => !!x));
  return list.map((r) => recordWire(scope, defs, r, !!r.parentId && ok.has(r.parentId)));
}

export async function recordViewWire(tx: Tx, scope: AccessScope, defs: ObjectTypeDef, v: RecordView) {
  const [record] = await recordsWire(tx, scope, defs, [v.record]);
  return { ...record!, links: v.links, children: v.children };
}

function fieldWire(f: FieldDef, defs: ObjectTypeDef, typeKeys: Map<Id, string>) {
  const spec = fieldType(f.type);
  const out: Record<string, unknown> = { key: f.key, name: f.name, type: f.type, required: f.required, unique: f.isUnique };
  if (f.options.choices) out.choices = f.options.choices.filter((c) => !c.archived).map((c) => ({ id: c.id, label: c.label }));
  if (f.type === "status")
    out.stages = (defs.stages.get(f.id) ?? []).filter((s) => !s.archivedAt).map((s) => ({ key: s.key, label: s.label, category: s.category }));
  if (spec.storage === "link") {
    out.targetObjectType = f.options.targetObjectTypeId ? typeKeys.get(f.options.targetObjectTypeId) ?? null : null;
    out.many = f.options.many !== false;
    if (f.options.inverseOf) out.backlink = true;
  }
  if (f.options.currency) out.currency = f.options.currency;
  if (f.options.participant) out.participant = true;
  // Whether naming someone here tells them.
  if (f.type === "person" || f.type === "people") out.notifyOnAssign = notifiesOnAssign(f);
  if (spec.storage === "none") out.readOnly = true;
  // Calculated fields are read-only; a value whose sources the caller can't read comes back null.
  if (isComputed(f)) { out.readOnly = true; out.resultType = f.options.resultType ?? null; }
  if (f.type === "ai" && f.options.ai) {
    const keyOf = (id: string) => (id === "title" ? "title" : defs.fields.find((x) => x.id === id)?.key ?? null);
    out.ai = { task: f.options.ai.task, inputs: f.options.ai.inputs.map(keyOf).filter(Boolean), ...(f.options.ai.extract ? { extract: f.options.ai.extract } : {}) };
  }
  return out;
}

/**
 * A role whose field the caller can't see is null. `chosen` says which roles a person set (the rest are
 * the defaults).
 */
function meaningWire(t: ObjectTypeDef, scope: AccessScope) {
  const r = rolesOf(t, scope.rules.hidden);
  const words = attrLabels(t);
  return {
    plural: nounsOf(t).many, titleLabel: words.title, idLabel: words.number,
    roles: {
      mainStatus: r.status?.key ?? null,
      deadline: { field: r.deadline.field?.key ?? null, trackedAgainst: r.deadline.status?.key ?? null },
      myWorkPeople: r.myWorkPeople.map((f) => f.key),
      chosen: r.chosen,
    },
  };
}

/** Only readable boards and their types. */
export interface WorkspaceExtras {
  workspace: { name: string; timezone: string; locale: string; weekStart: string; currency: string; linkExpiryDays: number; workingHours: { calendar: string; name: string } | null };
  folders: Array<{ id: string; key: string; name: string; position: number }>;
  clients?: ReadonlyMap<string, { key: string }>;
}

/**
 * A board missing from `cards` has no stored layout. A field a rule hides from the caller isn't named.
 * `customised` names the parts the board set.
 */
export function workspaceWire(scope: AccessScope, types: ObjectTypeDef[], cards: ReadonlyMap<Id, CardLayout> = new Map(), extras?: WorkspaceExtras) {
  const visible = visibleTypeIds(scope);
  const shown = types.filter((t) => visible.has(t.id) && !t.archivedAt);
  const typeKeys = new Map(shown.map((t) => [t.id, t.key]));
  const seenFields = (t: ObjectTypeDef) => t.fields.filter((f) => !f.archivedAt && !scope.rules.hidden.has(f.id));
  const boards = [...scope.grants.keys()].map((id) => scope.boards.get(id)!).filter((b) => !b.archivedAt)
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((b) => {
      const t = shown.find((x) => x.id === b.objectTypeId);
      const stored = cards.get(b.id) ?? null;
      return {
        key: b.key, name: b.name, objectType: typeKeys.get(b.objectTypeId) ?? null,
        canWrite: grantOn(scope, b.id).preset !== null, editPreset: grantOn(scope, b.id).preset,
        ...(t ? { card: { ...layoutOf(resolveCard(stored, { fields: seenFields(t), settings: t.settings })), customised: Object.keys(stored ?? {}) } } : {}),
        // Its chosen colour and icon (null: automatic), and its rail folder by key.
        ...(extras ? { look: b.look ?? null, folder: extras.folders.find((f) => f.id === b.folderId)?.key ?? null } : {}),
        ...(b.clientAccountId && extras?.clients?.has(b.clientAccountId) ? { client: extras.clients.get(b.clientAccountId)!.key } : {}),
      };
    });
  return {
    ...(extras ? { workspace: extras.workspace, folders: extras.folders.map(({ key, name, position }) => ({ key, name, position })) } : {}),
    boards,
    objectTypes: shown.map((t) => ({
      key: t.key, name: t.name, displayIdPrefix: t.numberPrefix,
      allowedParents: t.allowedParentTypeIds.map((id) => typeKeys.get(id)).filter(Boolean),
      ...meaningWire(t, scope),
      // A field hidden from the caller isn't described.
      fields: t.fields.filter((f) => !f.archivedAt && !scope.rules.hidden.has(f.id)).map((f) => {
        const w = fieldWire(f, t, typeKeys);
        if (f.options.targetBoardIds) w.targetBoards = f.options.targetBoardIds.flatMap((id) => {
          const board = scope.grants.has(id) && scope.boards.get(id);
          return board && !board.archivedAt ? [board.key] : [];
        });
        if (f.options.sourceType) w.sourceType = typeKeys.get(f.options.sourceType) ?? null;
        return scope.rules.readOnly.has(f.id) ? { ...w, readOnly: true } : w;
      }),
    })),
  };
}
