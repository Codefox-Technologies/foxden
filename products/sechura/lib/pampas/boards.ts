import { sql } from "drizzle-orm";
import {
  PAMPAS_SECHURA_FIELD_TYPES,
  PAMPAS_SECHURA_MAX_BOARDS,
  PAMPAS_SECHURA_MAX_CHOICES,
  PAMPAS_SECHURA_MAX_FIELDS,
  type PampasBoardField,
  type PampasBoardResponse,
  type PampasBoardsResponse,
  type PampasSechuraFieldType,
} from "@codefox/shared/contracts/pampas-sechura.ts";
import { loadActor, type Actor } from "@/lib/access/actor";
import { grantOn, loadAccessScope, type AccessScope } from "@/lib/access/boards";
import { fieldHidden, fieldReadOnly, presetAllows } from "@/lib/access/decision";
import { admittedByFeed } from "@/lib/access/feed";
import { loadTypeDefs } from "@/lib/core/defs";
import { fieldType, isComputed } from "@/lib/core/fields/registry";
import type { BoardRow, FieldDef, Id, ObjectTypeDef } from "@/lib/core/types";
import { mustAsk } from "@/lib/core/views/form-rules";
import { one, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { staffPrincipalByEmail } from "@/lib/principals/by-email";

/**
 * The boards a Pampas form may feed. The person named in the request, found by email among the staff, must
 * be able to ADD a record. No place in this workspace is `no_access` before any board is looked at. A
 * board they cannot add to is never listed, and `gone` when asked for by id, whatever the reason: the door
 * is not a way to learn which boards exist.
 */
const OFFERED = new Set<string>(PAMPAS_SECHURA_FIELD_TYPES);

/** Null when they have no place here. */
export async function pampasActor(tx: Tx, email: string): Promise<Actor | null> {
  const ws = await one<{ id: Id }>(tx, sql`SELECT id FROM workspace ORDER BY created_at LIMIT 1`);
  if (!ws) return null;
  const p = await staffPrincipalByEmail(tx, ws.id, email);
  if (!p || p.deactivatedAt) return null;
  return loadActor(tx, p.id, { channel: "suite", recentAuth: false, credentialId: null });
}

/** With Admin's access feed asked too. */
export async function admittedPampasActor(email: string, admitted: typeof admittedByFeed = admittedByFeed): Promise<Actor | null> {
  const actor = await withReadSnapshot((tx) => pampasActor(tx, email));
  return actor && (await admitted(actor.principal.id, actor.principal.kind)) ? actor : null;
}

/** Only if the scope's person may add a record to it. */
export function addableBoard(scope: AccessScope, boardId: string): BoardRow | null {
  const b = scope.boards.get(boardId);
  if (!b || b.archivedAt) return null;
  const g = grantOn(scope, b.id);
  return g.read && presetAllows(g.preset, "create", false) ? b : null;
}

const fillable = (scope: AccessScope, f: FieldDef): boolean =>
  !f.archivedAt && !isComputed(f) && !f.conversionId && OFFERED.has(f.type) && !fieldReadOnly(scope, f.id) && fieldType(f.type).storage !== "none";

function choicesOf(defs: ObjectTypeDef, f: FieldDef): string[] | undefined {
  const words = f.type === "status"
    ? (defs.stages.get(f.id) ?? []).filter((s) => !s.archivedAt).map((s) => s.label)
    : f.type === "select" || f.type === "multi_select" || f.type === "tags"
      ? (f.options.choices ?? []).filter((c) => !c.archived).map((c) => c.label)
      : null;
  return words?.filter((w) => w.length > 0 && w.length <= 200).slice(0, PAMPAS_SECHURA_MAX_CHOICES);
}

export interface FormFields { fields: PampasBoardField[]; blocked: string[] }

/**
 * `blocked`: required fields a form cannot fill. A required file field too: a record is made before its
 * files arrive. One hidden from the person is neither: the record command does not ask them for it.
 */
export function formFields(scope: AccessScope, defs: ObjectTypeDef): FormFields {
  const fields: PampasBoardField[] = [];
  const blocked: string[] = [];
  for (const f of defs.fields) {
    if (f.archivedAt || fieldHidden(scope, f.id)) continue;
    const ok = fillable(scope, f);
    if (mustAsk(f) && !fieldReadOnly(scope, f.id) && (!ok || f.type === "file")) { blocked.push(f.name.slice(0, 200)); continue; }
    if (!ok || fields.length >= PAMPAS_SECHURA_MAX_FIELDS || !/^[a-z][a-z0-9_]{0,62}$/.test(f.key)) continue;
    const choices = choicesOf(defs, f);
    fields.push({ key: f.key, name: f.name.slice(0, 200), type: f.type as PampasSechuraFieldType, required: mustAsk(f), ...(choices ? { choices } : {}) });
  }
  return { fields, blocked: blocked.slice(0, PAMPAS_SECHURA_MAX_FIELDS) };
}

/** By name. */
export async function boardsFor(viewerEmail: string, admitted?: typeof admittedByFeed): Promise<PampasBoardsResponse> {
  const actor = await admittedPampasActor(viewerEmail, admitted);
  if (!actor) return { state: "no_access" };
  return withReadSnapshot(async (tx) => {
    const scope = await loadAccessScope(tx, actor);
    const boards = [...scope.boards.values()]
      .filter((b) => addableBoard(scope, b.id))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      .slice(0, PAMPAS_SECHURA_MAX_BOARDS)
      .map((b) => ({ id: b.id, name: b.name.slice(0, 200) }));
    return { state: "found", boards };
  });
}

/** `base`: this install's own address. */
export async function boardFor(input: { viewerEmail: string; boardId: string }, base: string, admitted?: typeof admittedByFeed): Promise<PampasBoardResponse> {
  const actor = await admittedPampasActor(input.viewerEmail, admitted);
  if (!actor) return { state: "no_access" };
  return withReadSnapshot(async (tx) => {
    const scope = await loadAccessScope(tx, actor);
    const board = addableBoard(scope, input.boardId);
    if (!board) return { state: "gone" };
    const { fields, blocked } = formFields(scope, await loadTypeDefs(tx, board.objectTypeId));
    return { state: "found", board: { id: board.id, name: board.name.slice(0, 200), url: new URL(`/b/${board.key}`, base).toString() }, fields, blocked };
  });
}
